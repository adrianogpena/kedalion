import { dashboardJiraStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelRenderer } from "../../types";
import { ago, cfgList, cfgStr, chip, h, hint, meta, mrow, rows } from "../github/dom";
import { dataPanel } from "../github/panel";

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  tone: "neutral" | "info" | "ok";
  type: string;
  priority: string;
  assignee: string;
  reporter: string;
  updated: string;
  due: string;
  sprint: string;
  points: number | null;
  url: string;
}

export interface JiraCount {
  total: number;
  slices: { label: string; count: number }[];
  sampled?: number;
}

export interface JiraSprint {
  name: string;
  goal: string;
  daysLeft: number | null;
  done: number;
  total: number;
  todo: JiraIssue[];
  doing: JiraIssue[];
  finished: JiraIssue[];
}

const statusChip = (i: JiraIssue): HTMLElement => chip(i.status, i.tone === "neutral" ? "" : i.tone);
const priorityChip = (i: JiraIssue): HTMLElement => chip(i.priority, i.priority === "High" || i.priority === "Highest" ? "crit" : "");
const lane = (i: JiraIssue): "todo" | "doing" | "done" => (i.tone === "ok" ? "done" : i.tone === "info" ? "doing" : "todo");
const open = (ctx: PanelCtx, key: string): void => ctx.openSide("jira", { key });

function issueRow(i: JiraIssue, ctx: PanelCtx, cols: string[]): HTMLElement {
  const has = (c: string) => cols.includes(c);
  return mrow({
    name: i.summary,
    lead: h("span", { class: "gj-mono gj-key" }, i.key),
    attrs: { "data-jira": i.key },
    meta: meta(has("type") && i.type, has("assignee") && (i.assignee || S.unassigned), has("reporter") && !!i.reporter && S.by(i.reporter), has("updated") && ago(i.updated), has("due") && !!i.due && S.due(i.due), has("sprint") && !!i.sprint && i.sprint),
    trail: [has("priority") && !!i.priority && priorityChip(i), has("status") && statusChip(i)],
    onClick: () => open(ctx, i.key),
  });
}

function card(i: JiraIssue, ctx: PanelCtx, head: HTMLElement | false, foot: (string | false)[]): HTMLElement {
  const key = h("button", { type: "button", class: "nc-tcard-key" }, i.key);
  const el = h("article", { class: "nc-tcard", "data-jira": i.key }, h("header", {}, key, head), h("p", {}, i.summary), h("div", { class: "gj-meta" }, ...foot.map((f) => f && h("span", {}, f))));
  el.addEventListener("click", () => open(ctx, i.key));
  return el;
}

function board(columns: { title: string; cards: HTMLElement[] }[]): HTMLElement {
  return h(
    "div",
    { class: "nc-board gj-board" },
    ...columns.map((c) => h("section", { class: "nc-board-col" }, h("h4", { class: "nc-label" }, h("span", {}, c.title), h("span", { class: "nc-board-n" }, String(c.cards.length))), ...c.cards)),
  );
}

export const jiraIssuesRenderer: PanelRenderer = dataPanel("jira-issues", (body, data: { issues?: JiraIssue[] }, ctx) => {
  const items = data.issues ?? [];
  if (!items.length) {
    body.append(hint(S.emptyIssues));
    return 0;
  }
  const cols = cfgList(ctx.config.columns, []);
  if (cfgStr(ctx.config.view) === "board") {
    const L = S.lanes;
    body.append(
      board(
        (["todo", "doing", "done"] as const).map((k) => ({
          title: L[k],
          cards: items.filter((i) => lane(i) === k).map((i) => card(i, ctx, cols.includes("priority") && priorityChip(i), [cols.includes("assignee") && !!i.assignee && i.assignee, cols.includes("updated") && ago(i.updated)])),
        })),
      ),
    );
    return items.length;
  }
  const groupBy = cfgStr(ctx.config.groupBy, "none");
  if (groupBy === "none") {
    body.append(rows(...items.map((i) => issueRow(i, ctx, cols))));
    return items.length;
  }
  const groups = new Map<string, JiraIssue[]>();
  for (const i of items) {
    const k = ({ status: i.status, assignee: i.assignee || S.unassigned, priority: i.priority } as Record<string, string>)[groupBy] ?? "";
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  for (const [k, list] of groups) body.append(h("div", { class: "gj-grouphead" }, h("h4", {}, `${k} · ${list.length}`)), rows(...list.map((i) => issueRow(i, ctx, cols))));
  return items.length;
});

export const jiraCountRenderer: PanelRenderer = dataPanel("jira-count", (body, data: JiraCount, ctx) => {
  const display = cfgStr(ctx.config.display, "number");
  if (display === "number" || !data.slices.length) {
    body.append(h("div", { class: "gj-big-wrap" }, h("span", { class: "gj-big" }, String(data.total)), h("span", { class: "gj-muted" }, cfgStr(ctx.config.label) || S.issuesLabel)));
    return data.total;
  }
  const sec = h("div", { class: "gj-sec" });
  for (const s of data.slices) {
    const bar = h("i", {});
    bar.style.setProperty("--p", `${data.total ? (s.count / data.total) * 100 : 0}%`);
    sec.append(h("div", { class: "gj-bar", "data-slice": s.label }, h("span", { class: "gj-trunc" }, s.label || S.noValue(display)), bar, h("span", { class: "gj-num" }, String(s.count))));
  }
  if (data.sampled !== undefined && data.sampled < data.total) sec.append(h("small", { class: "gj-faint" }, S.sampled(data.sampled, data.total)));
  body.append(sec);
  return data.total;
});

export const jiraSprintRenderer: PanelRenderer = dataPanel(
  "jira-sprint",
  (body, s: JiraSprint | null, ctx) => {
    if (!s) {
      body.append(hint(S.noSprint));
      return undefined;
    }
    const cols = cfgList(ctx.config.columns, []);
    const todo = s.todo.length;
    const doing = s.doing.length;
    const fin = s.finished.length;
    const pct = s.total ? Math.round((fin / s.total) * 100) : 0;
    const seg = (n: number, attr: string): HTMLElement => {
      const el = h("i", attr ? { [attr]: "" } : {});
      el.style.flex = String(n);
      return el;
    };
    const lanes: [string, JiraIssue[]][] = [
      [S.lanes.todo, s.todo],
      [S.lanes.doing, s.doing],
      [S.lanes.done, s.finished],
    ];
    body.append(
      h(
        "div",
        { class: "gj-sec" },
        h("div", { class: "gj-line" }, h("b", {}, s.name), s.daysLeft !== null && h("span", { class: "gj-faint" }, S.daysLeft(s.daysLeft))),
        s.goal && h("span", { class: "gj-muted" }, s.goal),
        h("div", { class: "nc-tseg", title: S.sprintTitle(fin, doing, todo) }, seg(fin, "data-on"), seg(doing, "data-cur"), seg(todo, "")),
        h("small", { class: "gj-faint" }, S.sprintLine(fin, doing, todo, pct)),
      ),
      board(
        lanes.map(([title, list]) => ({
          title,
          cards: list.map((i) => card(i, ctx, cols.includes("type") && chip(i.type), [cols.includes("assignee") && (i.assignee || "—"), cols.includes("points") && S.points(i.points)])),
        })),
      ),
    );
    return undefined;
  },
  true,
);
