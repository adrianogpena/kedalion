import { expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { waitFor } from "../../../ui/test/core/fakes";
import { registerGithubJiraPanels } from "../../src/ext/g5";
import { panelRenderer, sideRenderer } from "../../src/registry";
import type { PanelCtx, SideCtx } from "../../src/types";

useDom();

interface Calls {
  acts: { action: string; payload: unknown; source?: string }[];
  sides: { type: string; arg: unknown }[];
  counts: (number | undefined)[];
  refreshes: number;
}

function fakeCtx(config: Record<string, unknown>): { ctx: PanelCtx; calls: Calls } {
  const calls: Calls = { acts: [], sides: [], counts: [], refreshes: 0 };
  const ctx = {
    config,
    act: async (action: string, payload?: unknown, source?: string) => {
      calls.acts.push({ action, payload, source });
      return null;
    },
    refresh: async () => void calls.refreshes++,
    openSide: (type: string, arg: unknown) => void calls.sides.push({ type, arg }),
    setCount: (n: number | undefined) => void calls.counts.push(n),
  } as unknown as PanelCtx;
  return { ctx, calls };
}

function mount(kind: string, config: Record<string, unknown>, data: unknown) {
  registerGithubJiraPanels();
  const body = document.createElement("div");
  const { ctx, calls } = fakeCtx(config);
  const handle = panelRenderer(kind)!.mount(body, ctx);
  handle.update(data, undefined);
  return { body, calls };
}

const now = new Date().toISOString();

const pr = (extra = {}) => ({
  id: "p1",
  number: 1423,
  title: "PRJ-1234 Retry failed jobs",
  url: "https://gh.test/acme/core-api/pull/1423",
  repo: "acme/core-api",
  author: "me",
  draft: false,
  state: "open",
  branch: "feature/x",
  labels: ["rc", "ready"],
  review: "approved",
  ci: "pass",
  failing: [],
  ticket: "PRJ-1234",
  linked: true,
  createdAt: now,
  updatedAt: now,
  additions: 120,
  deletions: 34,
  files: 6,
  conflicts: false,
  merge: "ready",
  threads: 2,
  comments: 3,
  base: "main",
  autoMerge: false,
  checks: { passed: 12, failed: 0, pending: 0, total: 12 },
  checkList: [{ name: "build", state: "success" }],
  approvals: { current: ["kim"], outdated: [] },
  ...extra,
});

const prCfg = { columns: ["repo", "review", "checks", "updated"], density: "detailed", rcLabel: ["rc"] };

test("registers every kind and side type, and unregisters them", () => {
  const off = registerGithubJiraPanels();
  for (const k of ["github-prs", "github-pr-query", "github-issues", "github-actions", "github-notifications", "github-releases", "github-overview", "github-tracked", "jira-issues", "jira-count", "jira-sprint"]) expect(panelRenderer(k)).toBeDefined();
  for (const t of ["pr", "issue", "jira"]) expect(sideRenderer(t)).toBeDefined();
  off();
  expect(panelRenderer("github-prs")).toBeUndefined();
  expect(sideRenderer("jira")).toBeUndefined();
});

test("github-prs renders chips, count, and a row click opens the pr side panel", () => {
  const { body, calls } = mount("github-prs", prCfg, { total: 1, items: [pr()] });
  expect(body.textContent).toContain("PRJ-1234 Retry failed jobs");
  expect(body.textContent).toContain("Ready to Merge");
  expect(body.textContent).toContain("Approved");
  expect(body.textContent).toContain("12/12");
  expect(body.textContent).toContain("RC");
  expect(calls.counts.at(-1)).toBe(1);
  (body.querySelector("[data-pr]") as HTMLElement).click();
  expect(calls.sides[0]!.type).toBe("pr");
  expect((calls.sides[0]!.arg as { item: { number: number } }).item.number).toBe(1423);
});

test("github-pr-query and the other list kinds show their empty text", () => {
  const empty: [string, unknown, string][] = [
    ["github-prs", { total: 0, items: [] }, "No pull requests."],
    ["github-pr-query", { total: 0, items: [] }, "No pull requests."],
    ["github-issues", { total: 0, items: [] }, "No issues."],
    ["github-actions", { items: [] }, "No workflow runs."],
    ["github-notifications", { items: [] }, "No notifications."],
    ["github-releases", { items: [] }, "No releases."],
    ["github-tracked", { items: [] }, "No tracked pull requests."],
    ["jira-issues", { issues: [] }, "No issues."],
    ["jira-sprint", null, "No active sprint."],
  ];
  for (const [kind, data, text] of empty) expect(mount(kind, {}, data).body.textContent).toContain(text);
});

test("github-issues row opens the issue side panel", () => {
  const issue = { id: "i1", number: 512, repo: "acme/core-api", title: "Export hangs", url: "u", state: "open", author: "kim", labels: ["bug"], assignees: ["me"], comments: 7, milestone: "R12", updatedAt: now };
  const { body, calls } = mount("github-issues", { columns: ["repo", "labels", "comments"] }, { total: 1, items: [issue] });
  expect(body.textContent).toContain("Export hangs");
  expect(body.textContent).toContain("7 comments");
  (body.querySelector("[data-issue]") as HTMLElement).click();
  expect(calls.sides[0]).toEqual({ type: "issue", arg: { item: issue } });
});

test("github-actions, notifications, releases and overview render fixtures", () => {
  const run = { id: "r1", title: "CI run", workflow: "ci.yml", url: "u", status: "failure", branch: "main", event: "push", actor: "me", durationMs: 192000, updatedAt: now };
  const a = mount("github-actions", { columns: ["branch", "duration"] }, { items: [run] }).body;
  expect(a.textContent).toContain("CI run");
  expect(a.textContent).toContain("Failed");
  expect(a.textContent).toContain("3m 12s");

  const n = mount("github-notifications", { columns: ["repo", "reason"] }, { items: [{ id: "n1", title: "Review requested", url: "u", repo: "acme/x", reason: "review_requested", type: "PullRequest", updatedAt: now }] }).body;
  expect(n.textContent).toContain("review requested");
  expect(n.textContent).toContain("Read only");

  const rel = (id: string, name: string, prerelease: boolean) => ({ id, tag: name, name, url: "u", prerelease, publishedAt: now });
  const r = mount("github-releases", {}, { items: [rel("1", "R12-rc2", true), rel("2", "R11.4", false), rel("3", "R11.3", false)] }).body;
  expect(r.textContent).toContain("Pre-release");
  expect(r.textContent?.match(/Latest/g)?.length).toBe(1);

  const o = mount("github-overview", { show: ["stars", "ci"] }, { url: "u", stars: 128, forks: 1, issues: 2, prs: 3, watchers: 4, pushedAt: now, defaultBranch: "main", ci: "pass" }).body;
  expect(o.querySelector('[data-tile="stars"]')?.textContent).toContain("128");
  expect(o.querySelector('[data-tile="ci"]')?.textContent).toContain("Passing");
  expect(o.querySelector('[data-tile="forks"]')).toBeNull();
});

const tracked = { owner: "acme", repo: "core-api", number: 1410, title: "Audit log export", url: "u", state: "open", draft: false, branch: "feature/a", labels: ["ready"], reviewDecision: "APPROVED", changesRequested: false, checks: { state: "passed", passed: 12, total: 12 }, ready: true, rc: false };

test("github-tracked track and untrack call the actions with their payloads", async () => {
  const { body, calls } = mount("github-tracked", {}, { items: [tracked] });
  expect(body.textContent).toContain("Audit log export");
  expect(body.textContent).toContain("Ready");
  (body.querySelector("[data-track]") as HTMLElement).click();
  (document.getElementById("tr-in") as HTMLInputElement).value = " acme/core-api#7 ";
  (document.querySelector("[data-ok]") as HTMLElement).click();
  await waitFor(() => calls.acts.length === 1);
  expect(calls.acts[0]).toEqual({ action: "track", payload: { ref: "acme/core-api#7" }, source: undefined });
  await waitFor(() => calls.refreshes === 1);
  (body.querySelector("[data-untrack]") as HTMLElement).click();
  await waitFor(() => calls.acts.length === 2);
  expect(calls.acts[1]).toEqual({ action: "untrack", payload: { owner: "acme", repo: "core-api", number: 1410 }, source: undefined });
});

const jiraIssue = (key: string, tone: string, extra = {}) => ({ key, summary: `Summary ${key}`, status: tone === "ok" ? "Done" : tone === "info" ? "In Progress" : "To Do", tone, type: "Bug", priority: "High", assignee: "me", reporter: "kim", updated: "1 h", due: "", sprint: "", points: 3, url: "u", ...extra });

test("jira-issues list and board render and open the jira side panel", () => {
  const data = { issues: [jiraIssue("PRJ-1", "info"), jiraIssue("PRJ-2", "ok"), jiraIssue("PRJ-3", "neutral")] };
  const list = mount("jira-issues", { view: "list", columns: ["status", "priority"], groupBy: "none" }, data);
  expect(list.body.textContent).toContain("Summary PRJ-1");
  expect(list.body.textContent).toContain("In Progress");
  (list.body.querySelector('[data-jira="PRJ-2"]') as HTMLElement).click();
  expect(list.calls.sides[0]).toEqual({ type: "jira", arg: { key: "PRJ-2" } });

  const board = mount("jira-issues", { view: "board", columns: ["priority"] }, data);
  expect(board.body.querySelectorAll(".nc-board-col").length).toBe(3);

  const grouped = mount("jira-issues", { view: "list", columns: ["status"], groupBy: "status" }, data);
  expect(grouped.body.textContent).toContain("Done · 1");
});

test("jira-count shows the number and the breakdown", () => {
  const data = { total: 20, slices: [{ label: "In Progress", count: 9 }, { label: "", count: 3 }], sampled: 12 };
  expect(mount("jira-count", { display: "number", label: "Open" }, data).body.textContent).toContain("20");
  const bars = mount("jira-count", { display: "assignee" }, data).body;
  expect(bars.querySelectorAll(".gj-bar").length).toBe(2);
  expect(bars.textContent).toContain("No assignee");
  expect(bars.textContent).toContain("Based on 12 of 20 issues.");
});

test("jira-sprint renders the progress and lanes", () => {
  const sprint = { name: "Sprint 48", goal: "Stabilise export", daysLeft: 6, done: 1, total: 4, todo: [jiraIssue("A-1", "neutral")], doing: [jiraIssue("A-2", "info"), jiraIssue("A-3", "info")], finished: [jiraIssue("A-4", "ok")] };
  const { body, calls } = mount("jira-sprint", { columns: ["assignee", "points"] }, sprint);
  expect(body.textContent).toContain("Sprint 48");
  expect(body.textContent).toContain("6 days left");
  expect(body.textContent).toContain("1 done · 2 in progress · 1 to do (25%)");
  expect(body.querySelectorAll(".nc-tcard").length).toBe(4);
  (body.querySelector('[data-jira="A-2"]') as HTMLElement).click();
  expect(calls.sides[0]!.type).toBe("jira");
});

function fakeSide(reply: (source: string, action: string) => unknown) {
  const acts: { source: string; action: string; payload: unknown }[] = [];
  const titles: string[] = [];
  const sctx = {
    config: {},
    act: async (source: string, action: string, payload?: unknown) => {
      acts.push({ source, action, payload });
      return reply(source, action);
    },
    setTitle: (t: string) => void titles.push(t),
    close: () => {},
  } as unknown as SideCtx;
  return { sctx, acts, titles };
}

test("pr side panel renders the fixture, tracks, and adds the RC tab when the rc action returns data", async () => {
  registerGithubJiraPanels();
  const el = document.createElement("div");
  const rc = { rc: { modules: [{ name: "core", steps: ["build"], builds: [{ date: "2026-12-09", version: "12.0.4", failed: false, steps: { build: "ok" } }] }], warnings: [] }, bot: [{ source: "bot", updatedAt: now, url: "u", lines: ["Build finished"] }], threads: { items: [], more: 0 } };
  const { sctx, acts, titles } = fakeSide((_s, a) => (a === "rc" ? rc : null));
  sideRenderer("pr")!.mount(el, { item: pr() }, sctx);
  expect(titles[0]).toBe("acme/core-api#1423");
  expect(el.textContent).toContain("PRJ-1234 Retry failed jobs");
  expect(el.textContent).toContain("Checks 12/12");
  expect(el.textContent).toContain("Approvals: 1 current");
  await waitFor(() => !!el.querySelector('[data-tab="rc"]'));
  expect(acts[0]).toEqual({ source: "github-prs", action: "rc", payload: { repo: "acme/core-api", number: 1423 } });
  (el.querySelector('[data-tab="rc"]') as HTMLElement).click();
  expect(el.textContent).toContain("Build finished");
  expect(el.textContent).toContain("12.0.4");
  (el.querySelector('[data-tab="ov"]') as HTMLElement).click();
  (el.querySelector("[data-track]") as HTMLElement).click();
  await waitFor(() => acts.some((a) => a.action === "track"));
  expect(acts.find((a) => a.action === "track")).toEqual({ source: "github-tracked", action: "track", payload: { ref: "acme/core-api#1423" } });
});

test("pr side panel without an rc reply has no RC tab, and a reference fetches the item", async () => {
  registerGithubJiraPanels();
  const el = document.createElement("div");
  const { sctx, acts } = fakeSide((_s, a) => (a === "pr" ? pr() : null));
  sideRenderer("pr")!.mount(el, { repo: "acme/core-api", number: 1423 }, sctx);
  await waitFor(() => el.textContent!.includes("PRJ-1234 Retry failed jobs"));
  expect(acts[0]).toEqual({ source: "github-prs", action: "pr", payload: { repo: "acme/core-api", number: 1423 } });
  expect(el.querySelector('[data-tab="rc"]')).toBeNull();
});

test("issue side panel renders its fixture", () => {
  registerGithubJiraPanels();
  const el = document.createElement("div");
  const { sctx } = fakeSide(() => null);
  const issue = { id: "i1", number: 512, repo: "acme/core-api", title: "Export hangs", url: "u", state: "open", author: "kim", labels: ["bug"], assignees: ["me"], comments: 7, milestone: "R12", updatedAt: now };
  sideRenderer("issue")!.mount(el, { item: issue }, sctx);
  expect(el.textContent).toContain("Export hangs");
  expect(el.textContent).toContain("R12");
});

test("jira side panel calls info with the key and renders the detail", async () => {
  registerGithubJiraPanels();
  const el = document.createElement("div");
  const info = {
    ...jiraIssue("PRJ-1234", "info"),
    parent: "PRJ-1100 Epic",
    labels: ["h2"],
    fixVersions: ["R12"],
    components: [],
    links: [{ label: "is blocked by", key: "PRJ-1301", summary: "Spike", status: "To Do", blocker: true }],
    originalEstimate: 36000,
    remainingEstimate: null,
    timeSpent: null,
    created: "14 d",
    description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Failed jobs stay failed." }] }] },
    subtasks: [{ key: "PRJ-1235", summary: "Reproduce", status: "Done" }],
    statusSince: "2 d",
    lastComment: { author: "kim", created: "3 h", body: "Reproduced on QA." },
  };
  const { sctx, acts } = fakeSide(() => info);
  sideRenderer("jira")!.mount(el, { key: "PRJ-1234" }, sctx);
  await waitFor(() => el.textContent!.includes("Failed jobs stay failed."));
  expect(acts[0]).toEqual({ source: "jira-issues", action: "info", payload: { key: "PRJ-1234" } });
  expect(el.textContent).toContain("PRJ-1301 Spike");
  expect(el.textContent).toContain("PRJ-1235 Reproduce");
  expect(el.textContent).toContain("Reproduced on QA.");
  expect(el.textContent).toContain("original 1d 2h");
});
