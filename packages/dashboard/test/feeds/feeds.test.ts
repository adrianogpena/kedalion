import { beforeEach, describe, expect, test } from "bun:test";
import { cleanConfig } from "../../src/ext/g3";
import { feedKinds, feedSources, parseOpml, resetGeocodeCache } from "../../src/ext/g15";
import { decodeEntities, feedUrls, mergeFeeds, parseFeed, stripHtml } from "../../src/feeds/rss";
import { forecastParams, mapForecast, placeName, wmoIcon, wmoKey } from "../../src/feeds/weather";
import { createTestSourceCtx } from "../../src/testing";
import type { DashboardSource } from "../../src/types";

const raw = {
  current: { time: "2026-10-21T10:15", temperature_2m: 18.2, apparent_temperature: 17, relative_humidity_2m: 60, weather_code: 2, wind_speed_10m: 11, is_day: 1 },
  hourly: {
    time: Array.from({ length: 48 }, (_, i) => `2026-10-${21 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`),
    temperature_2m: Array.from({ length: 48 }, (_, i) => i),
    weather_code: Array.from({ length: 48 }, () => 3),
  },
  daily: { time: ["2026-10-21", "2026-10-22", "2026-10-23"], weather_code: [0, 61, 95], temperature_2m_max: [20, 19, 18], temperature_2m_min: [10, 11, 12] },
};

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Hacker &amp; News</title>
  <link>https://example.com</link>
  <item>
    <title><![CDATA[First <b>post</b>]]></title>
    <link>https://example.com/1</link>
    <pubDate>Tue, 20 Oct 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[<p>Hello &amp; <a href="x">welcome</a></p><script>bad()</script>]]></description>
  </item>
  <item>
    <title>Second</title>
    <link>https://example.com/2</link>
    <pubDate>Wed, 21 Oct 2026 10:00:00 GMT</pubDate>
    <description>&lt;p&gt;Escaped &amp;amp; html&lt;/p&gt;</description>
  </item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Blog</title>
  <link href="https://atom.example/" rel="self"/>
  <entry>
    <title>Entry one</title>
    <link rel="self" href="https://atom.example/self"/>
    <link rel="alternate" href="https://atom.example/1?a=1&amp;b=2"/>
    <updated>2026-10-21T12:00:00Z</updated>
    <summary type="html">&lt;b&gt;Bold&lt;/b&gt; text</summary>
  </entry>
  <entry>
    <title>Entry two</title>
    <link href="https://atom.example/2"/>
    <published>2026-10-19T12:00:00Z</published>
    <content>Body two</content>
  </entry>
</feed>`;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const byId = (id: string): DashboardSource => feedSources().find((s) => s.id === id)!;
const configOf = (s: DashboardSource, over: Record<string, unknown>) => {
  const c = cleanConfig(s.fields, over);
  return s.normalise ? s.normalise(c) : c;
};

describe("weather helpers", () => {
  test("wmo codes map to keys and icons", () => {
    expect(wmoKey(0)).toBe("clear");
    expect(wmoKey(63)).toBe("rain");
    expect(wmoKey(95)).toBe("thunder");
    expect(wmoKey(1234)).toBe("unknown");
    expect(wmoIcon(0, true)).toBe("sun");
    expect(wmoIcon(0, false)).toBe("moon");
  });

  test("imperial adds unit params and days are clamped to 2-16", () => {
    expect(forecastParams(1, 2, "imperial", 5)).toContain("temperature_unit=fahrenheit");
    expect(forecastParams(1, 2, "imperial", 5)).toContain("wind_speed_unit=mph");
    expect(forecastParams(1, 2, "metric", 5)).not.toContain("fahrenheit");
    expect(forecastParams(1, 2, "metric", 1)).toContain("forecast_days=2");
  });

  test("maps current, the next 12 hours and the days", () => {
    const data = mapForecast(raw, "Lisbon, Portugal", "metric", 2);
    expect(data.found).toBe(true);
    expect(data.now?.temp).toBe(18.2);
    expect(data.hourly).toHaveLength(12);
    expect(data.hourly[0]!.time).toBe("2026-10-21T10:00");
    expect(data.daily.map((d) => d.max)).toEqual([20, 19]);
  });

  test("tolerates a missing body", () => {
    const data = mapForecast({}, "x", "metric", 3);
    expect(data.now).toBeUndefined();
    expect(data.hourly).toEqual([]);
  });

  test("place name", () => {
    expect(placeName({ name: "Lisbon", country: "Portugal" })).toBe("Lisbon, Portugal");
  });
});

describe("weather source", () => {
  beforeEach(() => resetGeocodeCache());

  test("an empty location finds nothing and sends no request", async () => {
    const ctx = createTestSourceCtx();
    const s = byId("weather");
    const data = await s.fetch!(configOf(s, { location: "  " }), ctx);
    expect(data.found).toBe(false);
    expect(ctx.requests).toHaveLength(0);
  });

  test("geocodes once per lower-cased location and uses the settings endpoints", async () => {
    const ctx = createTestSourceCtx({
      fetch: (url) => (url.includes("/search") ? json({ results: [{ name: "Lisbon", country: "Portugal", latitude: 38.7, longitude: -9.1 }] }) : json(raw)),
    });
    const s = byId("weather");
    const first = await s.fetch!(configOf(s, { location: "Lisbon" }), ctx);
    await s.fetch!(configOf(s, { location: "lisbon" }), ctx);
    expect(first.place).toBe("Lisbon, Portugal");
    const geocodes = ctx.requests.filter((r) => r.url.includes("/search"));
    expect(geocodes).toHaveLength(1);
    expect(geocodes[0]!.url.startsWith("https://geo.test/v1/search?name=Lisbon&count=1")).toBe(true);
    expect(ctx.requests.find((r) => r.url.includes("/forecast"))!.url.startsWith("https://forecast.test/v1/forecast?")).toBe(true);
    expect(s.settings).toEqual(["dashboard.endpoints"]);
  });

  test("an unknown place is found:false", async () => {
    const ctx = createTestSourceCtx({ fetch: () => json({}) });
    const s = byId("weather");
    expect((await s.fetch!(configOf(s, { location: "Nowhere" }), ctx)).found).toBe(false);
  });

  test("weather-places needs 3 characters, maps 6 results and swallows errors", async () => {
    const places = byId("weather-places").actions!["weather-places"]!;
    const ctx = createTestSourceCtx({
      fetch: () => json({ results: [{ name: "Lisbon", country: "Portugal" }, { country: "x" }, { name: "Lisboa", country: "Brazil" }] }),
    });
    expect(await places({ query: "Li" }, {}, ctx)).toEqual([]);
    expect(ctx.requests).toHaveLength(0);
    expect(await places({ query: "Lis" }, {}, ctx)).toEqual([
      { value: "Lisbon", label: "Lisbon, Portugal" },
      { value: "Lisboa", label: "Lisboa, Brazil" },
    ]);
    expect(ctx.requests[0]!.url).toContain("count=6");
    const failing = createTestSourceCtx({ fetch: () => new Response("", { status: 500 }) });
    expect(await places({ query: "Lisbon" }, {}, failing)).toEqual([]);
  });
});

describe("rss parser", () => {
  test("parses RSS 2.0 with CDATA and entities", () => {
    const feed = parseFeed(RSS);
    expect(feed.title).toBe("Hacker & News");
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0]).toMatchObject({ title: "First post", link: "https://example.com/1", summary: "Hello & welcome", source: "Hacker & News" });
    expect(feed.items[0]!.date).toBe(Date.parse("2026-10-20T10:00:00Z"));
    expect(feed.items[1]!.summary).toBe("Escaped & html");
  });

  test("parses Atom with link href and rel alternate", () => {
    const feed = parseFeed(ATOM);
    expect(feed.title).toBe("Atom Blog");
    expect(feed.items[0]).toMatchObject({ title: "Entry one", link: "https://atom.example/1?a=1&b=2", summary: "Bold text" });
    expect(feed.items[1]).toMatchObject({ link: "https://atom.example/2", summary: "Body two" });
  });

  test("merges sorted by date and caps", () => {
    const items = mergeFeeds([parseFeed(RSS), parseFeed(ATOM)], 3);
    expect(items.map((i) => i.title)).toEqual(["Entry one", "Second", "First post"]);
  });

  test("garbage gives an empty feed", () => {
    expect(parseFeed("not xml at all", "Fallback")).toEqual({ title: "Fallback", items: [] });
  });

  test("strips html and decodes entities", () => {
    expect(stripHtml("<div>a<br>b &#38; &#x41;</div>")).toBe("a b & A");
    expect(decodeEntities("&unknown; &lt;")).toBe("&unknown; <");
  });

  test("feed urls: http only, unique, limited", () => {
    expect(feedUrls("https://a.com/x\n\nftp://b\nhttps://a.com/x\n  http://c.com  ")).toEqual(["https://a.com/x", "http://c.com"]);
    expect(feedUrls(Array.from({ length: 12 }, (_, i) => `https://a.com/${i}`).join("\n"))).toHaveLength(10);
  });
});

describe("opml", () => {
  test("reads xmlUrl of each outline, http(s) only, unique", () => {
    const xml = `<opml><body><outline text="a" xmlUrl="https://a.io/feed?x=1&amp;y=2"/><outline xmlUrl='http://b.io/rss'/><outline xmlUrl="ftp://c.io"/><outline text="folder"><outline xmlUrl="https://a.io/feed?x=1&amp;y=2"/></outline></body></opml>`;
    expect(parseOpml(xml)).toEqual(["https://a.io/feed?x=1&y=2", "http://b.io/rss"]);
  });
});

describe("rss source", () => {
  const urls = "https://one.test/feed\nhttps://two.test/feed";
  const s = byId("rss");

  test("one failing feed is skipped, the others are merged", async () => {
    const ctx = createTestSourceCtx({ fetch: (url) => (url.includes("one.test") ? new Response("", { status: 500 }) : new Response(RSS)) });
    const items = await s.fetch!(configOf(s, { urls }), ctx);
    expect(items.map((i: { title: string }) => i.title)).toEqual(["Second", "First post"]);
  });

  test("an error only when every feed fails (the first error)", async () => {
    const ctx = createTestSourceCtx({ fetch: (url) => new Response("", { status: url.includes("one.test") ? 503 : 404 }) });
    await expect(s.fetch!(configOf(s, { urls }), ctx)).rejects.toMatchObject({ code: "source-upstream", message: "The service answered 503." });
  });

  test("no urls fetch nothing; max cuts the list", async () => {
    const ctx = createTestSourceCtx({ fetch: () => new Response(RSS) });
    expect(await s.fetch!(configOf(s, { urls: "" }), ctx)).toEqual([]);
    expect(ctx.requests).toHaveLength(0);
    expect(await s.fetch!(configOf(s, { urls: "https://one.test/f", max: 1 }), ctx)).toHaveLength(1);
  });

  test("toasts new items: one feed titles by feed, several by source", async () => {
    let body = RSS;
    const ctx = createTestSourceCtx({ fetch: () => new Response(body) });
    const one = configOf(s, { urls: "https://one.test/f" });
    await s.fetch!(one, ctx);
    body = RSS.replace("</channel>", "<item><title>Third</title><link>https://example.com/3</link></item></channel>");
    await s.fetch!(one, ctx);
    expect(ctx.toasts).toHaveLength(1);
    expect(ctx.toasts[0]).toMatchObject({ title: "New in Hacker & News", body: "Third" });

    const many = createTestSourceCtx({ key: "rss-many", fetch: () => new Response(body) });
    const cfg = configOf(s, { urls });
    await s.fetch!(cfg, many);
    body = RSS.replace("</channel>", "<item><title>Fourth</title><link>https://example.com/4</link></item></channel>");
    await s.fetch!(cfg, many);
    expect(many.toasts[0]!.title).toBe("New feed items");
    expect(many.toasts[0]!.body).toContain("Hacker & News: Fourth");
  });

  test("source declares its interval and notifies", () => {
    expect(s.ttl).toBe(15 * 60_000);
    expect(s.notifies).toBe(true);
  });
});

describe("exchange-rate", () => {
  const s = byId("exchange-rate");

  test("normalises the pair and the tracked pairs", () => {
    const c = configOf(s, { base: "usd", quote: "eur", track: "gbp/brl, USD>EUR; jpy-jpy gbp>brl", days: 90 });
    expect(c).toMatchObject({ base: "USD", quote: "EUR", track: "GBP>BRL", days: 90 });
    expect(configOf(s, { base: "x1", quote: "12" })).toMatchObject({ base: "USD", quote: "" });
  });

  test("the api key is a secret field, never a plain value", () => {
    expect(configOf(s, { apiKey: "plain-key" }).apiKey).toBe("");
    expect(configOf(s, { apiKey: { $vault: "ref1" } }).apiKey).toEqual({ $vault: "ref1" });
  });

  test("history returns the collector history of the pair", async () => {
    const ctx = createTestSourceCtx();
    expect(await s.actions!.history!(undefined, configOf(s, { quote: "EUR" }), ctx)).toEqual({ updates: [], dates: [], values: [] });
  });

  test("kind uses the fx collector source and has no fetch", () => {
    expect(s.fetch).toBeUndefined();
    expect(feedKinds().find((k) => k.id === "exchange-rate")!.source).toBe("fx");
  });
});

describe("feed kinds", () => {
  test("sizes and sources", () => {
    const kinds = Object.fromEntries(feedKinds().map((k) => [k.id, k]));
    expect(kinds.weather!.size).toEqual({ w: 5, h: 12, minW: 2, minH: 5 });
    expect(kinds.rss!.size).toEqual({ w: 6, h: 14, minW: 2, minH: 5 });
    expect(kinds.rss!.fields.map((f) => f.key)).toEqual(["urls", "max", "showSummary", "showSource", "notify"]);
    expect(kinds["exchange-rate"]!.size).toEqual({ w: 4, h: 8, minW: 2, minH: 5 });
    expect(kinds.weather!.source).toBe("weather");
  });
});
