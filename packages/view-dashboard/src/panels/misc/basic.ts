import type { PanelConfig } from "@kedalion/contract/dashboard";
import { dashboardCalendarMiscStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { str } from "./cfg";
import { icon } from "../ops/dom";
import { h, hint } from "./dom";

export type Tone = "ok" | "warn" | "crit";

export interface LinkItem {
  label: string;
  url: string;
}

const HTTP = /^https?:\/\//i;

/** `label | url` per line (split at the last `|`); blank lines, `#` comments and non-http(s) URLs are skipped; a bare URL labels itself. */
export function parseLinks(text: string, opts: { max?: number; templates?: boolean } = {}): LinkItem[] {
  const out: LinkItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const bar = line.lastIndexOf("|");
    const url = (bar < 0 ? line : line.slice(bar + 1)).trim();
    if (!HTTP.test(url) && !(opts.templates && url.startsWith("{{"))) continue;
    const label = bar < 0 ? "" : line.slice(0, bar).trim();
    out.push({ label: label || url, url });
    if (opts.max !== undefined && out.length >= opts.max) break;
  }
  return out;
}

/** Tone of a used share (0-100): above 90 `crit`, above 70 `warn`, else `ok`. */
export const barTone = (usedPercent: number): Tone => (usedPercent > 90 ? "crit" : usedPercent > 70 ? "warn" : "ok");

/** Tone of an URL check: `crit` when down or errored, `warn` from 2000 ms, else `ok`. */
export const healthTone = (r: { ok: boolean; error?: string; latencyMs: number }): Tone => (r.error || !r.ok ? "crit" : r.latencyMs >= 2000 ? "warn" : "ok");

const bare = (url: string): string => url.replace(/^https?:\/\//i, "");
const isHttp = (url: string): boolean => HTTP.test(url);

/* ---- links ---- */

const linkNode = (x: LinkItem, cls: string, kids: (Node | string)[]): HTMLElement =>
  isHttp(x.url) ? h("a", { class: cls, href: x.url, "data-url": x.url }, ...kids) : h("span", { class: cls, "data-url": x.url }, ...kids);

export function renderLinks(cfg: PanelConfig): HTMLElement {
  const items = parseLinks(str(cfg, "items"));
  if (!items.length) return hint(S.linksEmpty, S.linksEmptyHint);
  const root = h("div", { "data-link-scope": "panel:links" });
  if (str(cfg, "layout", "list") === "tiles") {
    root.append(h("div", { class: "cm-tilegrid" }, ...items.map((x) => linkNode(x, "cm-linktile", [h("b", {}, x.label), h("small", { class: "cm-faint cm-trunc" }, bare(x.url))]))));
  } else {
    root.append(h("ul", { class: "cm-rows" }, ...items.map((x) => h("li", {}, linkNode(x, "cm-row cm-link", [icon("link"), h("span", { class: "cm-main cm-trunc" }, x.label), h("span", { class: "cm-end cm-faint cm-trunc" }, bare(x.url))])))));
  }
  return root;
}

/* ---- notes ---- */

export const renderNotes = (cfg: PanelConfig): HTMLElement =>
  str(cfg, "text").trim() ? h("div", { class: "cm-notes" }, str(cfg, "text")) : hint(S.notesEmpty, S.notesEmptyHint);

/* ---- url-health ---- */

export interface HealthRow {
  label: string;
  url: string;
  status: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

const isRow = (v: unknown): v is HealthRow => typeof v === "object" && v !== null && typeof (v as HealthRow).url === "string";

export function renderUrlHealth(cfg: PanelConfig, data: unknown): HTMLElement {
  const rows = Array.isArray(data) ? data.filter(isRow) : [];
  if (!rows.length) return hint(S.urlsEmpty, S.urlsEmptyHint);
  const text = (r: HealthRow): string => r.error ?? (r.ok ? `${r.status} · ${r.latencyMs} ms` : String(r.status));
  const root = h("div", {});
  if (str(cfg, "layout", "list") === "dots") {
    root.append(h("div", { class: "cm-dots" }, ...rows.map((r) => h("span", { class: "cm-chip", "data-t": healthTone(r), title: `${r.url} · ${text(r)}` }, h("i", { class: "cm-dot" }), r.label || r.url))));
  } else {
    root.append(
      h(
        "ul",
        { class: "cm-rows", "data-link-scope": "panel:url-health" },
        ...rows.map((r) => {
          const t = healthTone(r);
          return h(
            "li",
            {},
            linkNode({ label: r.label, url: r.url }, "cm-row cm-link", [
              h("i", { class: "cm-dot", "data-t": t }),
              h("div", { class: "cm-main" }, h("b", { class: "cm-trunc" }, r.label || r.url), h("small", { class: "cm-faint cm-trunc" }, r.url)),
              h("span", { class: t === "ok" ? "cm-faint" : t === "warn" ? "cm-warn" : "cm-crit" }, text(r)),
            ]),
          );
        }),
      ),
    );
  }
  const env = str(cfg, "environment");
  if (env) root.append(h("div", { class: "cm-foot" }, S.environment(env)));
  return root;
}

/* ---- json-metric ---- */

export function renderJsonMetric(cfg: PanelConfig, data: unknown): HTMLElement {
  const d = (typeof data === "object" && data !== null ? data : {}) as { value?: unknown; raw?: unknown };
  const shown = typeof d.value === "number" ? String(d.value) : typeof d.raw === "string" ? d.raw : S.noValue;
  const unit = str(cfg, "unit");
  return h(
    "div",
    { class: "cm-clock" },
    h("span", { class: "cm-big" }, shown, shown !== S.noValue && unit ? h("small", { class: "cm-muted cm-unit" }, ` ${unit}`) : null),
    h("span", { class: "cm-muted" }, str(cfg, "label") || str(cfg, "path") || str(cfg, "url")),
  );
}

/* ---- system ---- */

export interface SystemData {
  cpu: number;
  memory: { usedBytes: number; totalBytes: number };
  disk: { freeBytes: number; totalBytes: number } | null;
  uptimeSec: number;
}

const gb = (b: number): string => (b / 1024 ** 3).toFixed(1);

export function uptimeText(sec: number): string {
  const d = Math.floor(sec / 86_400);
  const hrs = Math.floor((sec % 86_400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d} d ${hrs} h` : hrs > 0 ? `${hrs} h ${m} m` : `${m} m`;
}

export interface SystemRow {
  key: string;
  label: string;
  text: string;
  /** Used share 0-100; `undefined` for the uptime and an unavailable disk. */
  pct?: number;
  tone?: Tone;
}

export function systemRows(data: SystemData, show: readonly string[]): SystemRow[] {
  const rows: SystemRow[] = [];
  for (const key of show) {
    if (key === "cpu") rows.push({ key, label: S.cpu, text: `${data.cpu}%`, pct: data.cpu, tone: barTone(data.cpu) });
    else if (key === "memory") {
      const pct = data.memory.totalBytes > 0 ? (data.memory.usedBytes / data.memory.totalBytes) * 100 : 0;
      rows.push({ key, label: S.memory, text: `${gb(data.memory.usedBytes)} / ${gb(data.memory.totalBytes)} GB`, pct, tone: barTone(pct) });
    } else if (key === "disk") {
      if (!data.disk || data.disk.totalBytes <= 0) rows.push({ key, label: S.disk, text: S.unavailable });
      else {
        const pct = (1 - data.disk.freeBytes / data.disk.totalBytes) * 100;
        rows.push({ key, label: S.disk, text: `${gb(data.disk.freeBytes)} / ${gb(data.disk.totalBytes)} GB`, pct, tone: barTone(pct) });
      }
    } else if (key === "uptime") rows.push({ key, label: S.uptime, text: uptimeText(data.uptimeSec) });
  }
  return rows;
}

const isSystem = (v: unknown): v is SystemData => typeof v === "object" && v !== null && typeof (v as SystemData).cpu === "number" && typeof (v as SystemData).memory === "object";

export function renderSystem(cfg: PanelConfig, data: unknown): HTMLElement {
  const show = Array.isArray(cfg.show) ? (cfg.show as unknown[]).filter((x): x is string => typeof x === "string") : [];
  if (!show.length) return hint(S.systemEmpty);
  if (!isSystem(data)) return h("div", {});
  const rows = systemRows(data, show);
  const mark = (r: SystemRow): string | null => (r.tone && r.tone !== "ok" ? r.tone : null);
  if (str(cfg, "layout", "tiles") === "bars") {
    return h(
      "div",
      { class: "cm-sec" },
      ...rows.map((r) => {
        const bar = h("i", {});
        bar.style.setProperty("--p", `${Math.max(0, Math.min(100, r.pct ?? 0))}%`);
        return h("div", { class: "cm-bar", "data-cols": "sys", "data-t": mark(r) }, h("span", {}, r.label), r.pct === undefined ? h("span", {}) : bar, h("span", { class: "cm-num" }, r.text));
      }),
    );
  }
  return h("div", { class: "cm-tiles" }, ...rows.map((r) => h("div", { class: "cm-tile", "data-t": mark(r) }, h("small", {}, r.label), h("b", {}, r.text))));
}

function simple(kind: string, render: (cfg: PanelConfig, data: unknown) => Node): PanelRenderer {
  return {
    kind,
    mount(body, ctx) {
      let last: unknown;
      const draw = (): void => body.replaceChildren(render(ctx.config, last));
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
}

export const basicPanels: PanelRenderer[] = [
  simple("links", renderLinks),
  simple("notes", renderNotes),
  simple("url-health", renderUrlHealth),
  simple("json-metric", renderJsonMetric),
  simple("system", renderSystem),
];
