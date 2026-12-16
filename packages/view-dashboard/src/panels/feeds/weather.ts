import type { PanelConfig } from "@kedalion/contract/dashboard";
import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { cfgList, cfgNum, cfgStr, h, hint, isObj } from "./dom";

export interface WeatherNow {
  temp: number;
  feels: number;
  humidity: number;
  wind: number;
  code: number;
  isDay: boolean;
}
export interface WeatherHour {
  time: string;
  temp: number;
  code: number;
}
export interface WeatherDay {
  date: string;
  max: number;
  min: number;
  code: number;
}
export interface WeatherData {
  found: boolean;
  place: string;
  units: "metric" | "imperial";
  now?: WeatherNow;
  hourly: WeatherHour[];
  daily: WeatherDay[];
}

/** The text key of a WMO weather code (same table as the server). */
export function wmoKey(code: number): string {
  if (code === 0) return "clear";
  if (code === 1) return "mainlyClear";
  if (code === 2) return "partlyCloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 55) return "drizzle";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "freezingRain";
  if (code >= 61 && code <= 65) return "rain";
  if (code >= 71 && code <= 77) return "snow";
  if (code >= 80 && code <= 82) return "showers";
  if (code === 85 || code === 86) return "snowShowers";
  if (code >= 95 && code <= 99) return "thunder";
  return "unknown";
}

const sunny = (code: number): boolean => code <= 2;
const wmoText = (code: number): string => S.wmo[wmoKey(code)] ?? S.wmo.unknown!;
const deg = (v: number, units: string): string => `${Math.round(v)}${units === "imperial" ? "°F" : "°C"}`;
const svgIcon = (name: string): SVGElement => {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
};
const glyph = (code: number, isDay = true): SVGElement => svgIcon(sunny(code) ? (isDay ? "sun" : "moon") : "cloud");

const isWeather = (v: unknown): v is WeatherData => isObj(v) && typeof v.found === "boolean" && Array.isArray(v.hourly) && Array.isArray(v.daily);

function nowBlock(w: WeatherData): HTMLElement | null {
  const n = w.now;
  if (!n) return null;
  return h(
    "div",
    { class: "fd-sec fd-wnow" },
    glyph(n.code, n.isDay),
    h("span", { class: "fd-big" }, deg(n.temp, w.units)),
    h("div", {}, h("div", {}, wmoText(n.code)), h("small", { class: "fd-faint" }, `${S.weatherFeels(deg(n.feels, w.units))} · ${S.weatherHumidity(n.humidity)} · ${S.weatherWind(n.wind, w.units === "imperial")}`)),
    h("small", { class: "fd-end" }, w.place),
  );
}

function hourlyBlock(w: WeatherData, compact = false): HTMLElement {
  return h(
    "div",
    { class: compact ? "fd-sec fd-compact" : "fd-sec" },
    h("h4", {}, S.weatherNext12),
    h("div", { class: "fd-hours" }, ...w.hourly.slice(0, 12).map((x) => h("span", { class: "fd-tile" }, h("small", {}, `${x.time.slice(11, 13)}:00`), glyph(x.code), h("b", {}, deg(x.temp, w.units))))),
  );
}

const weekday = (date: string): string => {
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? date : (S.weekdays[d.getDay()] ?? date);
};

function todayBlock(w: WeatherData): HTMLElement | null {
  const n = w.now;
  if (!n) return null;
  const t = w.daily[0];
  return h(
    "div",
    { class: "fd-sec fd-today" },
    h("small", { class: "fd-faint" }, w.place),
    h("div", { class: "fd-today-main" }, glyph(n.code, n.isDay), h("span", { class: "fd-huge" }, deg(n.temp, w.units))),
    h("div", { class: "fd-today-text" }, wmoText(n.code)),
    h("small", { class: "fd-faint" }, [t ? `${deg(t.max, w.units)} / ${deg(t.min, w.units)}` : "", S.weatherFeels(deg(n.feels, w.units)), S.weatherHumidity(n.humidity), S.weatherWind(n.wind, w.units === "imperial")].filter(Boolean).join(" · ")),
  );
}

function dailyBlock(w: WeatherData, days: number, column: boolean, from = 0): HTMLElement {
  const list = w.daily.slice(from, from + days);
  if (column) {
    return h(
      "div",
      { class: "fd-sec" },
      h("h4", {}, S.weatherDaily),
      ...list.map((d) => h("div", { class: "fd-wrow" }, h("span", {}, weekday(d.date)), glyph(d.code), h("span", { class: "fd-muted" }, wmoText(d.code)), h("span", { class: "fd-num" }, `${deg(d.max, w.units)} / ${deg(d.min, w.units)}`))),
    );
  }
  return h(
    "div",
    { class: "fd-sec" },
    h("h4", {}, S.weatherDaily),
    h("div", { class: "fd-tilegrid" }, ...list.map((d) => h("span", { class: "fd-tile" }, h("small", {}, weekday(d.date)), glyph(d.code), h("b", {}, deg(d.max, w.units)), h("small", {}, deg(d.min, w.units))))),
  );
}

export function renderWeather(cfg: PanelConfig, data: unknown): HTMLElement {
  const location = cfgStr(cfg, "location").trim();
  if (!location) return hint(S.weatherNoLocation);
  const root = h("div", { class: "fd-weather" });
  if (!isWeather(data)) return root;
  if (!data.found) return hint(S.weatherNotFound, S.weatherNotFoundHint(location));
  const layout = cfgStr(cfg, "layout", "today");
  const days = Math.max(1, Math.min(7, cfgNum(cfg, "days", 5)));
  const show = cfgList(cfg, "show");
  const parts: (HTMLElement | null)[] =
    layout === "today"
      ? [todayBlock(data), hourlyBlock(data, true), dailyBlock(data, 4, true, 1)]
      : layout === "current"
      ? [nowBlock(data)]
      : layout === "forecastRow" || layout === "forecastColumn"
        ? [dailyBlock(data, days, layout === "forecastColumn")]
        : [show.includes("now") ? nowBlock(data) : null, show.includes("hourly") ? hourlyBlock(data) : null, show.includes("daily") ? dailyBlock(data, days, false) : null];
  for (const p of parts) if (p) root.append(p);
  return root;
}

export const weatherPanel: PanelRenderer = {
  kind: "weather",
  mount(body, ctx) {
    let last: unknown;
    const draw = (): void => body.replaceChildren(renderWeather(ctx.config, last));
    draw();
    return {
      update(data) {
        last = data;
        draw();
      },
      destroy: () => body.replaceChildren(),
    };
  },
};
