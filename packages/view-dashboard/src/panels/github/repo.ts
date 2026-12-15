import { dashboardGithubStrings as S } from "@kedalion/strings";
import type { PanelRenderer } from "../../types";
import { icon } from "../ops/dom";
import { ago, cfgList, chip, dot, duration, h, hint, meta, mrow, openUrl, rows } from "./dom";
import type { NotificationItem, ReleaseItem, RepoStats, RunItem } from "./model";
import { dataPanel } from "./panel";

const RUN_TONE: Record<RunItem["status"], [string, string]> = {
  success: ["ok", S.success],
  failure: ["crit", S.failed],
  in_progress: ["info", S.running],
  queued: ["info", S.queued],
  cancelled: ["", S.cancelled],
  other: ["", S.other],
};

export const actionsRenderer: PanelRenderer = dataPanel("github-actions", (body, data: { items?: RunItem[] }, ctx) => {
  const items = data.items ?? [];
  if (!items.length) {
    body.append(hint(S.emptyRuns));
    return 0;
  }
  const cols = cfgList(ctx.config.columns, []);
  body.append(
    rows(
      ...items.map((r) => {
        const [tone, label] = RUN_TONE[r.status] ?? RUN_TONE.other;
        return mrow({
          name: r.title,
          lead: dot(tone),
          attrs: { "data-run": r.id },
          meta: meta(
            r.workflow,
            cols.includes("branch") && h("span", { class: "gj-mono" }, r.branch),
            cols.includes("event") && r.event,
            cols.includes("actor") && r.actor,
            cols.includes("duration") && duration(r.durationMs),
            cols.includes("updated") && ago(r.updatedAt),
          ),
          trail: [chip(label, tone)],
          onClick: () => openUrl(r.url),
        });
      }),
    ),
  );
  return items.length;
});

export const notificationsRenderer: PanelRenderer = dataPanel("github-notifications", (body, data: { items?: NotificationItem[] }, ctx) => {
  const items = data.items ?? [];
  if (!items.length) {
    body.append(hint(S.emptyNotifications));
    return 0;
  }
  const cols = cfgList(ctx.config.columns, []);
  body.append(
    rows(
      ...items.map((n) =>
        mrow({
          name: n.title,
          attrs: { "data-notification": n.id },
          meta: meta(cols.includes("repo") && n.repo, cols.includes("reason") && n.reason.replace(/_/g, " "), cols.includes("type") && n.type, cols.includes("updated") && ago(n.updatedAt)),
          onClick: () => openUrl(n.url),
        }),
      ),
    ),
    h("div", { class: "gj-foot" }, S.notificationsFoot),
  );
  return items.length;
});

export const releasesRenderer: PanelRenderer = dataPanel("github-releases", (body, data: { items?: ReleaseItem[] }) => {
  const items = data.items ?? [];
  if (!items.length) {
    body.append(hint(S.emptyReleases));
    return 0;
  }
  const latest = items.find((r) => !r.prerelease);
  body.append(
    rows(
      ...items.map((r) =>
        mrow({
          name: r.name,
          lead: icon("tag"),
          attrs: { "data-release": r.id },
          meta: meta(r.tag, ago(r.publishedAt)),
          trail: [r.prerelease ? chip(S.preRelease, "warn") : r === latest ? chip(S.latest, "ok") : null],
          onClick: () => openUrl(r.url),
        }),
      ),
    ),
  );
  return items.length;
});

export const overviewRenderer: PanelRenderer = dataPanel("github-overview", (body, data: RepoStats, ctx) => {
  const O = S.overview;
  const tiles: Record<string, readonly [string, string]> = {
    stars: [O.stars, String(data.stars)],
    forks: [O.forks, String(data.forks)],
    issues: [O.issues, String(data.issues)],
    prs: [O.prs, String(data.prs)],
    watchers: [O.watchers, String(data.watchers)],
    push: [O.push, ago(data.pushedAt)],
    ci: [O.ci, { pass: O.ciPass, fail: O.ciFail, pending: O.ciPending, none: O.ciNone }[data.ci]],
  };
  const show = cfgList(ctx.config.show, []).filter((k) => k in tiles);
  if (!show.length) {
    body.append(h("span", { class: "gj-faint" }, S.nothingSelected));
    return undefined;
  }
  body.append(
    h(
      "div",
      { class: "gj-tiles" },
      ...show.map((k) => {
        const [label, value] = tiles[k] ?? ["", ""];
        return h("div", { class: "gj-tile", "data-tile": k, ...(k === "ci" && data.ci === "fail" ? { "data-t": "crit" } : {}) }, h("small", {}, label), h("b", {}, value));
      }),
    ),
  );
  return undefined;
});
