import { cleanFxConfig, currencyCode, fxHistory, mapLimit, parseTrack } from "@kedalion/collectors";
import { notifyField, readLimited, sourceFetch } from "../ext/g3";
import type { DashboardSource, PanelField, PanelKind, SourceCtx } from "../types";
import { feedUrls, mergeFeeds, parseFeed, type Feed, type FeedItem } from "./rss";
import { emptyWeather, forecastParams, mapForecast, placeName, type WeatherData, type WeatherUnits } from "./weather";

const MAX_FEED_BYTES = 5_000_000;
const MIN = 60_000;
const JSON_HEADERS = { "user-agent": "Kedalion", accept: "application/json" };
const FEED_HEADERS = { "user-agent": "Kedalion", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" };

// --- weather --------------------------------------------------------------------------------

const LOCATION: PanelField = { key: "location", type: "string", default: "", maxLength: 80, options: "weather-places" };
const UNITS: PanelField = { key: "units", type: "enum", default: "metric", values: ["metric", "imperial"] };
const DAYS: PanelField = { key: "days", type: "number", default: 5, min: 1, max: 7, integer: true };
const WEATHER_KIND_FIELDS: readonly PanelField[] = [
  LOCATION,
  UNITS,
  { key: "show", type: "list", default: ["now", "daily"], values: ["now", "hourly", "daily"] },
  DAYS,
  { key: "layout", type: "enum", default: "today", values: ["today", "full", "current", "forecastRow", "forecastColumn"] },
];

interface Place {
  lat: number;
  lon: number;
  name: string;
}
const places = new Map<string, Place>();

/** Forgets the geocoded places (tests). */
export const resetGeocodeCache = (): void => places.clear();

async function geocode(ctx: SourceCtx, location: string): Promise<Place | undefined> {
  const base = ctx.settings().endpoints.weatherGeocode;
  const key = `${base}|${location.trim().toLowerCase()}`;
  const hit = places.get(key);
  if (hit) return hit;
  const res = await sourceFetch(ctx, `${base}/search?name=${encodeURIComponent(location.trim())}&count=1`, { headers: JSON_HEADERS });
  const found = ((await res.json()) as any)?.results?.[0];
  if (typeof found?.latitude !== "number" || typeof found?.longitude !== "number") return undefined;
  const place = { lat: found.latitude, lon: found.longitude, name: placeName(found) };
  places.set(key, place);
  return place;
}

const weather: DashboardSource<{ location: string; units: WeatherUnits; days: number }, WeatherData> = {
  id: "weather",
  fields: [LOCATION, UNITS, DAYS],
  ttl: 30 * MIN,
  settings: ["dashboard.endpoints"],
  async fetch({ location, units, days }, ctx) {
    if (!location.trim()) return emptyWeather(units);
    const place = await geocode(ctx, location);
    if (!place) return emptyWeather(units);
    const res = await sourceFetch(ctx, `${ctx.settings().endpoints.weatherForecast}/forecast?${forecastParams(place.lat, place.lon, units, days)}`, { headers: JSON_HEADERS });
    return mapForecast(await res.json(), place.name, units, days);
  },
};

const weatherPlaces: DashboardSource = {
  id: "weather-places",
  fields: [],
  settings: ["dashboard.endpoints"],
  actions: {
    "weather-places": async (payload, _config, ctx) => {
      const raw = (payload as { query?: unknown } | null | undefined)?.query;
      const q = typeof raw === "string" ? raw.trim() : "";
      if (q.length < 3) return [];
      try {
        const res = await sourceFetch(ctx, `${ctx.settings().endpoints.weatherGeocode}/search?name=${encodeURIComponent(q)}&count=6`, { headers: JSON_HEADERS });
        const found: any[] = ((await res.json()) as any)?.results ?? [];
        return found.filter((f) => typeof f?.name === "string").map((f) => ({ value: f.name as string, label: placeName(f) }));
      } catch {
        return [];
      }
    },
  },
};

// --- rss ------------------------------------------------------------------------------------

const RSS_URLS: PanelField = { key: "urls", type: "text", default: "", maxLength: 4000 };
const RSS_MAX: PanelField = { key: "max", type: "number", default: 20, min: 1, max: 50, integer: true };
const RSS_FIELDS: readonly PanelField[] = [RSS_URLS, RSS_MAX, notifyField(true)];

async function loadFeed(ctx: SourceCtx, url: string): Promise<Feed> {
  const res = await sourceFetch(ctx, url, { headers: FEED_HEADERS });
  const { text } = await readLimited(res, MAX_FEED_BYTES);
  return parseFeed(text, new URL(url).hostname);
}

const rss: DashboardSource<{ urls: string; max: number }, FeedItem[]> = {
  id: "rss",
  fields: RSS_FIELDS,
  ttl: 15 * MIN,
  notifies: true,
  async fetch({ urls, max }, ctx) {
    const list = feedUrls(urls);
    if (list.length === 0) return [];
    const results = await mapLimit(list, 4, async (url): Promise<{ feed: Feed } | { error: unknown }> => {
      try {
        return { feed: await loadFeed(ctx, url) };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return { error };
      }
    });
    const feeds = results.flatMap((r) => ("feed" in r ? [r.feed] : []));
    if (feeds.length === 0) throw (results[0] as { error: unknown }).error;
    const items = mergeFeeds(feeds, max);
    ctx.changes(items, {
      key: (i) => i.link || i.title,
      sig: () => "",
      title: feeds.length === 1 ? `New in ${feeds[0]!.title}` : "New feed items",
      line: (i) => (feeds.length === 1 ? i.title : `${i.source}: ${i.title}`),
      url: (i) => i.link || undefined,
      panel: "rss",
    });
    return items;
  },
};

// --- exchange-rate --------------------------------------------------------------------------

const FX_FIELDS: readonly PanelField[] = [
  { key: "base", type: "string", default: "USD", maxLength: 3 },
  { key: "quote", type: "string", default: "", maxLength: 3 },
  { key: "track", type: "string", default: "", maxLength: 120 },
  { key: "days", type: "enum", default: 30, values: [7, 30, 90] },
  { key: "apiKey", type: "string", default: "", maxLength: 64, secret: true },
];

const exchangeRate: DashboardSource<{ base: string; quote: string; track: string; days: number }> = {
  id: "exchange-rate",
  fields: FX_FIELDS,
  normalise(config) {
    const base = currencyCode(config.base, "USD");
    const quote = currencyCode(config.quote, "");
    const track = parseTrack(config.track.slice(0, 120), `${base}>${quote}`)
      .map((p) => `${p.base}>${p.quote}`)
      .join(" ");
    return { ...config, base, quote, track };
  },
  actions: {
    history: (_payload, config, ctx) => {
      const { base, quote, days } = cleanFxConfig(config);
      return fxHistory(ctx.db, { base, quote, days }, ctx.now());
    },
  },
};

export function feedSources(): DashboardSource[] {
  return [weather, weatherPlaces, rss, exchangeRate];
}

export function feedKinds(): PanelKind[] {
  return [
    { id: "weather", category: "feeds", size: { w: 5, h: 12, minW: 2, minH: 5 }, fields: WEATHER_KIND_FIELDS, source: "weather" },
    {
      id: "rss",
      category: "feeds",
      size: { w: 6, h: 14, minW: 2, minH: 5 },
      fields: [RSS_URLS, RSS_MAX, { key: "showSummary", type: "boolean", default: false }, { key: "showSource", type: "boolean", default: true }, notifyField(true)],
      source: "rss",
    },
    { id: "exchange-rate", category: "feeds", size: { w: 4, h: 8, minW: 2, minH: 5 }, fields: FX_FIELDS, source: "fx" },
  ];
}
