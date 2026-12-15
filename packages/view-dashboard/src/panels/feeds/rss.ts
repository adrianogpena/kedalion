import type { PanelConfig } from "@kedalion/contract/dashboard";
import { dashboardFeedsDailyStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { cfgBool, cfgNum, cfgStr, h, hint, isObj } from "./dom";

export interface FeedItem {
  title: string;
  link: string;
  /** Epoch ms; 0 when the item has no valid date. */
  date: number;
  summary: string;
  source: string;
}

const isItem = (v: unknown): v is FeedItem => isObj(v) && typeof v.title === "string" && typeof v.link === "string";

/** Age text: `40 min`, `2 h`, `3 d`; empty for undated items. */
export function ageText(date: number, now: number): string {
  if (!date) return "";
  const min = Math.max(0, Math.floor((now - date) / 60_000));
  if (min < 60) return S.minutes(min);
  if (min < 1440) return S.hours(Math.floor(min / 60));
  return S.days(Math.floor(min / 1440));
}

export function renderRss(cfg: PanelConfig, data: unknown, now: number = Date.now()): HTMLElement {
  const urls = cfgStr(cfg, "urls")
    .split("\n")
    .filter((x) => x.trim());
  if (!urls.length) return hint(S.rssNoFeeds, S.rssNoFeedsHint);
  const items = (Array.isArray(data) ? data.filter(isItem) : []).slice(0, cfgNum(cfg, "max", 20));
  const root = h("div", { "data-link-scope": "panel:rss" });
  if (data === undefined) return root;
  if (!items.length) return hint(S.rssEmpty);
  const source = cfgBool(cfg, "showSource", true);
  const summary = cfgBool(cfg, "showSummary", false);
  root.append(
    h(
      "ul",
      { class: "fd-rows" },
      ...items.map((r) => {
        const age = ageText(r.date, now);
        return h(
          "li",
          {},
          h(
            r.link ? "a" : "span",
            { class: "fd-row fd-item", href: r.link || null, "data-url": r.link || null },
            h(
              "div",
              { class: "fd-main" },
              h("span", { class: "fd-name" }, r.title),
              h("div", { class: "fd-meta" }, source ? h("span", {}, r.source) : null, age ? h("span", {}, age) : null),
              summary && r.summary ? h("span", { class: "fd-muted fd-small" }, r.summary) : null,
            ),
          ),
        );
      }),
    ),
  );
  return root;
}

export const rssPanel: PanelRenderer = {
  kind: "rss",
  mount(body, ctx) {
    let last: unknown;
    const draw = (): void => body.replaceChildren(renderRss(ctx.config, last));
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
