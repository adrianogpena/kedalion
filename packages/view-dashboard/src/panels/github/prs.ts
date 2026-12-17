import { dashboardGithubStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelRenderer } from "../../types";
import { icon } from "../../../../ui/src/overlays/dom";
import { ago, cfgList, cfgStr, chip, dot, h, hint, meta, mrow, rows } from "./dom";
import type { IssueItem, PrItem } from "./model";
import { dataPanel } from "./panel";

export function prChip(p: PrItem): HTMLElement | null {
  const c = prChipBase(p);
  if (c && p.failing.length > 0 && p.ci === "fail") c.setAttribute("title", S.failingTitle(p.failing.join(", ")));
  return c;
}

function prChipBase(p: PrItem): HTMLElement | null {
  if (p.draft) return chip(S.draft);
  if (p.state.toLowerCase() === "merged") return chip(S.merged, "ok");
  if (p.state.toLowerCase() === "closed") return chip(S.closed);
  if (p.ci === "pass" && p.merge !== "none") return p.merge === "ready" ? chip(S.readyToMerge, "ok") : chip(S.blocked, "warn");
  switch (p.ci) {
    case "pass":
      return chip(S.passed, "ok");
    case "fail":
      return chip(S.failed, "crit");
    case "pending":
      return chip(S.running, "info");
    case "policy":
      return chip(S.policyPending, "warn");
    default:
      return chip(S.noChecks);
  }
}

export function reviewChip(p: PrItem): HTMLElement | null {
  switch (p.review) {
    case "approved":
      return chip(S.approved, "ok");
    case "changes":
      return chip(S.changesRequested, "crit");
    case "required":
      return chip(S.reviewNeeded, "warn");
    default:
      return null;
  }
}

function chipTitled(text: string, tone: string, title: string): HTMLElement {
  const c = chip(text, tone);
  c.setAttribute("title", title);
  return c;
}

const hasLabel = (labels: readonly string[], wanted: readonly string[]): boolean =>
  wanted.some((w) => !!w.trim() && labels.some((l) => l.toLowerCase().includes(w.trim().toLowerCase())));

const labelChips = (labels: readonly string[]): HTMLElement => h("span", { class: "gj-labels" }, ...labels.map((l) => chip(l)));

function prRow(p: PrItem, ctx: PanelCtx): HTMLElement {
  const cols = cfgList(ctx.config.columns, []);
  const has = (c: string) => cols.includes(c);
  const rc = cfgList(ctx.config.rcLabel, []);
  const m = [
    has("repo") && `${p.repo}#${p.number}`,
    has("author") && p.author,
    has("branch") && h("span", { class: "gj-mono" }, p.branch),
    has("ticket") && !!p.ticket && h("span", {}, p.linked && icon("link"), ` ${p.ticket}`),
    has("size") && S.size(p.additions, p.deletions, p.files),
    has("created") && S.opened(ago(p.createdAt)),
    has("updated") && ago(p.updatedAt),
    has("labels") && p.labels.length > 0 && labelChips(p.labels),
  ];
  return mrow({
    name: p.title,
    meta: m.some(Boolean) ? meta(...m) : undefined,
    compact: cfgStr(ctx.config.density) === "compact",
    attrs: { "data-pr": p.id },
    trail: [
      has("ticket") && !p.linked && p.state.toLowerCase() === "open" && chipTitled(S.noTicket, "warn", S.noTicketTitle(p.ticket)),
      p.conflicts && chip(S.conflictsChip, "crit"),
      hasLabel(p.labels, rc) && chip(S.rc, "info"),
      has("review") && reviewChip(p),
      has("checks") && prChip(p),
      has("checks") && p.checks.total > 0 && h("span", { class: "gj-faint gj-num", title: S.checksTitle }, `${p.checks.passed}/${p.checks.total}`),
      p.threads > 0 && h("span", { class: "gj-faint gj-thr", title: S.threadsTitle }, icon("code"), String(p.threads)),
    ],
    onClick: () => ctx.openSide("pr", { item: p }),
  });
}

function prsBody(body: HTMLElement, data: { items?: PrItem[] }, ctx: PanelCtx): number | undefined {
  const items = data.items ?? [];
  if (!items.length) {
    body.append(hint(S.emptyPrs));
    return 0;
  }
  body.append(rows(...items.map((p) => prRow(p, ctx))));
  return items.length;
}

export const prsRenderer: PanelRenderer = dataPanel("github-prs", prsBody);
export const prQueryRenderer: PanelRenderer = dataPanel("github-pr-query", prsBody);

function issueRow(i: IssueItem, ctx: PanelCtx): HTMLElement {
  const cols = cfgList(ctx.config.columns, []);
  const has = (c: string) => cols.includes(c);
  return mrow({
    name: i.title,
    lead: dot(i.state.toLowerCase() === "open" ? "ok" : ""),
    compact: cfgStr(ctx.config.density) === "compact",
    attrs: { "data-issue": i.id },
    meta: meta(
      has("repo") && `${i.repo}#${i.number}`,
      has("author") && i.author,
      has("assignees") && i.assignees.length > 0 && i.assignees.join(", "),
      has("comments") && S.comments(i.comments),
      has("milestone") && !!i.milestone && i.milestone,
      has("labels") && i.labels.length > 0 && labelChips(i.labels),
      has("updated") && ago(i.updatedAt),
    ),
    onClick: () => ctx.openSide("issue", { item: i }),
  });
}

export const issuesRenderer: PanelRenderer = dataPanel("github-issues", (body, data: { items?: IssueItem[] }, ctx) => {
  const items = data.items ?? [];
  if (!items.length) {
    body.append(hint(S.emptyIssues));
    return 0;
  }
  body.append(rows(...items.map((i) => issueRow(i, ctx))));
  return items.length;
});
