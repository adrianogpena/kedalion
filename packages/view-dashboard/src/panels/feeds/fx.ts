import type { PanelConfig } from "@kedalion/contract/dashboard";
import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelRenderer, SideRenderer } from "../../types";
import { cfgNum, cfgStr, h, hint, isObj } from "./dom";

const iconBtn = (name: string): SVGElement => {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
};

export interface FxSeries {
  base: string;
  quote: string;
  dates: string[];
  values: number[];
  live?: boolean;
}
export interface FxData extends FxSeries {
  tracked?: FxSeries[];
}
export interface FxUpdate {
  at: string;
  value: number;
  change: number;
  percent: number;
  live?: boolean;
}
export interface FxHistory {
  updates: FxUpdate[];
  dates: string[];
  values: number[];
}

const isSeries = (v: unknown): v is FxSeries => isObj(v) && Array.isArray(v.values) && v.values.every((x) => typeof x === "number");

export interface FxSummary {
  value: number;
  change: number;
  percent: number;
}

/** Latest value, change against the first value and percent; `undefined` for an empty series. */
export function fxSummary(values: readonly number[]): FxSummary | undefined {
  const first = values[0];
  const last = values.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const change = last - first;
  return { value: last, change, percent: first ? (change / first) * 100 : 0 };
}

const sign = (n: number): string => (n >= 0 ? "+" : "");

function spark(values: readonly number[]): SVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "fd-spark");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("preserveAspectRatio", "none");
  const mn = Math.min(...values);
  const mx = Math.max(...values);
  const range = mx - mn || 1;
  const pts = values.map((x, i) => `${((i / Math.max(1, values.length - 1)) * 100).toFixed(1)},${(100 - ((x - mn) / range) * 90 - 5).toFixed(1)}`);
  const area = document.createElementNS(ns, "path");
  area.setAttribute("class", "a");
  area.setAttribute("d", `M0,100 L${pts.join(" L")} L100,100Z`);
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", `M${pts.join(" L")}`);
  svg.append(area, line);
  return svg;
}

export interface FxActions {
  switchPair(): void;
  openHistory(): void;
}

export function renderFx(cfg: PanelConfig, data: unknown, actions: FxActions): HTMLElement {
  const base = cfgStr(cfg, "base", "USD");
  const quote = cfgStr(cfg, "quote");
  const days = cfgNum(cfg, "days", 30);
  const sw = h("button", { type: "button", class: "nc-btn", "data-icon": "", "data-size": "sm", "data-act": "fx-switch", title: S.fxSwitch, "aria-label": S.fxSwitch }, iconBtn("sort"));
  sw.addEventListener("click", actions.switchPair);
  const hist = h("button", { type: "button", class: "nc-btn", "data-icon": "", "data-size": "sm", "data-act": "fx-history", title: S.fxHistory, "aria-label": S.fxHistory }, iconBtn("clock"));
  hist.addEventListener("click", actions.openHistory);
  const head = h("div", { class: "fd-toolbar" }, h("span", { class: "fd-muted" }, S.fxPair(base, quote)), h("span", { class: "fd-end" }, sw, hist));
  const root = h("div", {}, head);
  if (!quote) root.append(hint(S.fxChooseCurrency, S.fxChooseCurrencyHint));
  else if (base === quote) root.append(hint(S.fxSame, S.fxSameHint));
  else if (isSeries(data)) {
    const sum = fxSummary(data.values);
    if (!sum) root.append(hint(S.fxNoData));
    else {
      const tracked = (isObj(data) && Array.isArray(data.tracked) ? (data.tracked as unknown[]) : []).filter(isSeries);
      root.append(
        h(
          "div",
          { class: "fd-sec" },
          h(
            "div",
            { class: "fd-fxhead" },
            h("span", { class: "fd-big" }, sum.value.toFixed(4)),
            h("span", { class: `fd-num ${sum.change >= 0 ? "fd-ok" : "fd-crit"}`, "data-fx-change": "" }, `${sign(sum.change)}${sum.change.toFixed(4)} (${sum.percent.toFixed(2)}%)`),
            data.live ? h("span", { class: "fd-chip" }, S.fxLive) : null,
          ),
          spark(data.values),
          h("small", { class: "fd-faint" }, S.fxDays(days)),
          ...tracked.flatMap((t) => {
            const last = t.values.at(-1);
            return last === undefined ? [] : [h("div", { class: "fd-wrow", "data-cols": "pair" }, h("span", {}, `${t.base}/${t.quote}`), h("span", { class: "fd-num" }, last.toFixed(4)))];
          }),
        ),
      );
    }
  }
  return root;
}

export const fxPanel: PanelRenderer = {
  kind: "exchange-rate",
  mount(body, ctx: PanelCtx) {
    let last: unknown;
    const actions: FxActions = {
      switchPair() {
        const base = cfgStr(ctx.config, "base", "USD");
        const quote = cfgStr(ctx.config, "quote");
        if (quote) void ctx.saveConfig({ base: quote, quote: base });
      },
      openHistory: () => ctx.openSide("fx", {}),
    };
    const draw = (): void => body.replaceChildren(renderFx(ctx.config, last, actions));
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

const isHistory = (v: unknown): v is FxHistory => isObj(v) && Array.isArray(v.updates);

const stamp = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function renderHistory(data: FxHistory): HTMLElement {
  if (!data.updates.length) return hint(S.fxSideEmpty);
  const rows = [...data.updates].reverse();
  return h(
    "table",
    { class: "fd-table" },
    h("thead", {}, h("tr", {}, h("th", {}, S.fxColTime), h("th", {}, S.fxColRate), h("th", {}, S.fxColChange))),
    h(
      "tbody",
      {},
      ...rows.map((u) =>
        h(
          "tr",
          { "data-live": u.live ? "" : null },
          h("td", {}, stamp(u.at), u.live ? h("span", { class: "fd-chip" }, S.fxLive) : null),
          h("td", { class: "fd-num" }, u.value.toFixed(4)),
          h("td", { class: `fd-num ${u.change >= 0 ? "fd-ok" : "fd-crit"}` }, `${sign(u.change)}${u.change.toFixed(4)} (${u.percent.toFixed(2)}%)`),
        ),
      ),
    ),
  );
}

export const fxSide: SideRenderer = {
  type: "fx",
  mount(el, _arg, ctx) {
    let gone = false;
    ctx.setTitle(S.fxSideTitle);
    el.replaceChildren(h("p", { class: "fd-faint" }, S.fxSideLoading));
    ctx
      .act("exchange-rate", "history")
      .then((r) => {
        if (!gone) el.replaceChildren(isHistory(r) ? renderHistory(r) : hint(S.fxSideFailed));
      })
      .catch(() => {
        if (!gone) el.replaceChildren(hint(S.fxSideFailed));
      });
    return {
      destroy() {
        gone = true;
        el.replaceChildren();
      },
    };
  },
};
