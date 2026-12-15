import { dashboardJiraStrings as S } from "@kedalion/strings";
import type { SideRenderer } from "../../types";
import { chip, clear, errText, h } from "../github/dom";
import { fold, kv } from "../github/side";
import type { JiraSideArg } from "../github/model";

interface JiraInfo {
  key: string;
  summary: string;
  status: string;
  tone: "neutral" | "info" | "ok";
  type: string;
  priority: string;
  assignee: string;
  reporter: string;
  parent: string;
  labels: string[];
  fixVersions: string[];
  components: string[];
  links: { label: string; key: string; summary: string; status: string; blocker: boolean }[];
  points: number | null;
  originalEstimate: number | null;
  remainingEstimate: number | null;
  timeSpent: number | null;
  updated: string;
  created: string;
  due: string;
  sprint: string;
  description: unknown;
  subtasks: { key: string; summary: string; status: string }[];
  statusSince: string;
  lastComment: { author: string; created: string; body: unknown } | null;
  url: string;
}

const BLOCK = new Set(["paragraph", "heading", "listItem", "bulletList", "orderedList", "codeBlock", "blockquote", "rule"]);

/** Plain text of an Atlassian document (API v3) or a string (API v2). */
export function adfText(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(adfText).join("");
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return "\n";
  const inner = (n.content ?? []).map(adfText).join("");
  return n.type && BLOCK.has(n.type) ? `${inner}\n` : inner;
}

/** "1w 2d", "3d 4h", "45m" from seconds (8-hour days, 5-day weeks). */
export function fmtEstimate(sec: number | null): string {
  if (!sec) return "";
  const m = Math.round(sec / 60);
  const parts: string[] = [];
  const w = Math.floor(m / (60 * 8 * 5));
  const d = Math.floor((m % (60 * 8 * 5)) / (60 * 8));
  const hr = Math.floor((m % (60 * 8)) / 60);
  const mi = m % 60;
  if (w) parts.push(`${w}w`);
  if (d) parts.push(`${d}d`);
  if (hr) parts.push(`${hr}h`);
  if (mi && !w && !d) parts.push(`${mi}m`);
  return parts.join(" ");
}

const paragraphs = (text: string): HTMLElement[] =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => h("p", { class: "gj-p" }, l));

function render(el: HTMLElement, j: JiraInfo): void {
  const est = [j.points != null ? S.side.points(j.points) : "", j.originalEstimate ? S.side.original(fmtEstimate(j.originalEstimate)) : "", j.remainingEstimate ? S.side.left(fmtEstimate(j.remainingEstimate)) : "", j.timeSpent ? S.side.spent(fmtEstimate(j.timeSpent)) : ""]
    .filter(Boolean)
    .join(" · ");
  const chips = (l: string[]) => (l.length ? h("span", { class: "gj-labels" }, ...l.map((x) => chip(x))) : undefined);
  const desc = adfText(j.description).trim();
  const comment = j.lastComment ? adfText(j.lastComment.body).trim() : "";
  el.append(
    h(
      "div",
      { class: "gj-sec" },
      h("div", { class: "gj-chips" }, chip(j.status, j.tone === "neutral" ? "" : j.tone), j.type && chip(j.type), j.priority && chip(j.priority, j.priority === "High" ? "crit" : "")),
      h("b", {}, `${j.key} ${j.summary}`),
      h("span", { class: "gj-muted" }, `${j.assignee || S.unassigned}${j.reporter ? S.side.reportedBy(j.reporter) : ""}${j.statusSince ? S.side.inStatusFor(j.status, j.statusSince) : ""}`),
    ),
  );
  if (desc) el.append(fold(S.side.description, ...paragraphs(desc)));
  const fields = kv([
    [S.side.type, j.type],
    [S.side.parent, j.parent],
    [S.side.estimation, est],
    [S.side.fixVersions, j.fixVersions.join(", ")],
    [S.side.labels, chips(j.labels)],
    [S.side.components, j.components.join(", ")],
    [S.side.sprint, j.sprint],
    [S.side.reporter, j.reporter],
    [S.side.due, j.due],
    [S.side.updated, j.updated],
    [S.side.age, j.created ? S.side.created(j.created) : ""],
    [S.side.inStatus, j.statusSince ? S.side.since(j.statusSince) : ""],
  ]);
  if (fields.childElementCount) el.append(fold(S.side.fields, fields));
  if (j.links.length) el.append(fold(S.side.links, ...j.links.map((l) => h("div", { class: "gj-line", "data-link": l.key }, h("span", { class: l.blocker ? "gj-crit" : "gj-faint" }, l.label), h("span", {}, `${l.key} ${l.summary}`)))));
  if (j.subtasks.length) el.append(fold(S.side.subtasks, ...j.subtasks.map((s) => h("div", {}, `${s.key} ${s.summary}`))));
  if (j.lastComment) el.append(fold(S.side.lastComment, h("b", {}, j.lastComment.author), h("span", { class: "gj-faint" }, ` ${j.lastComment.created}`), ...paragraphs(comment)));
}

export const jiraSideRenderer: SideRenderer = {
  type: "jira",
  mount(el, arg, sctx) {
    const { key } = arg as JiraSideArg;
    let destroyed = false;
    el.classList.add("gj-side");
    sctx.setTitle(key);
    el.append(h("span", { class: "gj-faint" }, S.side.loading));
    void sctx
      .act("jira-issues", "info", { key })
      .then((r) => {
        if (destroyed) return;
        clear(el);
        if (!r) el.append(h("span", { class: "gj-faint" }, S.side.notFound));
        else render(el, r as JiraInfo);
      })
      .catch((e) => {
        if (destroyed) return;
        clear(el);
        el.append(h("span", { class: "gj-faint" }, errText(e, S.side.failed)));
      });
    return {
      destroy() {
        destroyed = true;
        clear(el);
      },
    };
  },
};
