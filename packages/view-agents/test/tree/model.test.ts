import { expect, test } from "bun:test";
import type { AgentAccount, AgentSessionView, AgentsTree } from "@kedalion/contract/agents";
import { buildRows, dropPatches, elapsed, orderSessions, statusLabel, statusTip, type TreeRow } from "../../src/tree/model";

function sess(id: string, over: Partial<AgentSessionView> = {}): AgentSessionView {
  return {
    id,
    account: "a1",
    project: "p1",
    cwd: null,
    gitBranch: null,
    name: null,
    title: `title ${id}`,
    firstPrompt: null,
    displayName: `title ${id}`,
    updatedAt: 1000,
    pinned: null,
    archived: false,
    status: "idle",
    statusSince: 1000,
    live: false,
    external: false,
    shellOnly: false,
    errorMessage: null,
    contextPercent: null,
    startupContextPercent: null,
    model: null,
    effort: null,
    version: null,
    launchId: null,
    ...over,
  };
}

const emptyTree = (over: Partial<AgentsTree> = {}): AgentsTree => ({ folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "manual", view: "normal", ...over });
const projects = [
  { key: "p1", name: "alpha", path: "/p/alpha" },
  { key: "p2", name: "Beta", path: "/p/beta" },
  { key: "p3", name: "gamma", path: "/p/gamma" },
];
const ids = (rows: TreeRow[]): string[] => rows.map((r) => ("rowKey" in r ? r.rowKey : r.kind));
const sessionIds = (rows: TreeRow[]): string[] => rows.filter((r) => r.kind === "session").map((r) => (r as { id: string }).id);

test("manual order: fresh first, then unknown newest first, then stored order", () => {
  const list = [
    sess("a", { updatedAt: 10 }),
    sess("b", { updatedAt: 20 }),
    sess("c", { updatedAt: 30 }),
    sess("d", { updatedAt: 40 }),
    sess("new", { updatedAt: 5, title: null, firstPrompt: null, hasTranscript: false }),
  ];
  const out = orderSessions(list, "manual", ["b", "a"]);
  expect(out.map((s) => s.id)).toEqual(["new", "d", "c", "b", "a"]);
});

test("pinned sessions hold top and bottom, newest first", () => {
  const list = [
    sess("m", { updatedAt: 50 }),
    sess("t1", { pinned: "top", updatedAt: 10 }),
    sess("t2", { pinned: "top", updatedAt: 20 }),
    sess("b1", { pinned: "bottom", updatedAt: 90 }),
    sess("b2", { pinned: "bottom", updatedAt: 30 }),
  ];
  expect(orderSessions(list, "recent").map((s) => s.id)).toEqual(["t2", "t1", "m", "b1", "b2"]);
});

test("recent and actionable orders", () => {
  const list = [
    sess("idle", { status: "idle", updatedAt: 40 }),
    sess("err", { status: "exited", updatedAt: 10 }),
    sess("wait", { status: "needs-you", updatedAt: 20 }),
    sess("done", { status: "done", updatedAt: 60 }),
    sess("run", { status: "running", updatedAt: 30 }),
    sess("stop", { status: "stopped", updatedAt: 70 }),
  ];
  expect(orderSessions(list, "recent").map((s) => s.id)).toEqual(["stop", "done", "idle", "run", "wait", "err"]);
  expect(orderSessions(list, "actionable").map((s) => s.id)).toEqual(["err", "done", "wait", "run", "idle", "stop"]);
});

test("cap keeps the newest n plus live, non-stopped, selected and checked", () => {
  const list = [
    sess("s1", { status: "stopped", updatedAt: 100 }),
    sess("s2", { status: "stopped", updatedAt: 90 }),
    sess("s3", { status: "stopped", updatedAt: 80 }),
    sess("s4", { status: "stopped", updatedAt: 70 }),
    sess("old-live", { status: "stopped", live: true, updatedAt: 1 }),
    sess("old-idle", { status: "idle", updatedAt: 2 }),
    sess("old-sel", { status: "stopped", updatedAt: 3 }),
    sess("old-hidden", { status: "stopped", updatedAt: 4 }),
  ];
  const rows = buildRows({ sessions: list, tree: emptyTree({ sort: "recent" }), projects, cap: 2, keep: new Set(["old-sel"]) });
  expect(sessionIds(rows)).toEqual(["s1", "s2", "old-sel", "old-idle", "old-live"]);
});

test("a filter lifts the cap and drops empty nodes", () => {
  const list = [sess("a", { status: "stopped", updatedAt: 3 }), sess("b", { status: "stopped", updatedAt: 2 }), sess("c", { status: "stopped", updatedAt: 1 }), sess("z", { project: "p2" })];
  const rows = buildRows({ sessions: list, tree: emptyTree({ sort: "recent" }), projects, cap: 1, visible: new Set(["a", "b", "c"]) });
  expect(sessionIds(rows)).toEqual(["a", "b", "c"]);
  expect(rows.filter((r) => r.kind === "project").map((r) => (r as { projectKey: string }).projectKey)).toEqual(["p1"]);
});

test("archived and foreign-hidden sessions are not listed", () => {
  const list = [sess("a"), sess("arch", { archived: true }), sess("f", { foreign: true }), sess("other", { project: "unknown" })];
  expect(sessionIds(buildRows({ sessions: list, tree: emptyTree(), projects }))).toEqual(["a", "f"]);
  expect(sessionIds(buildRows({ sessions: list, tree: emptyTree(), projects, showAllSessions: false }))).toEqual(["a"]);
});

test("projects without sessions keep a node with an empty row", () => {
  const rows = buildRows({ sessions: [], tree: emptyTree(), projects: projects.slice(0, 1) });
  expect(rows.map((r) => r.kind)).toEqual(["project", "empty"]);
});

test("top level: stored order first, then alphabetical; folders first with their members in stored order", () => {
  const tree = emptyTree({
    folders: [{ id: "f1", name: "Work", items: ["p3", "p1"] }],
    topOrder: ["p2"],
  });
  const rows = buildRows({ sessions: [], tree, projects: [...projects, { key: "p4", name: "Delta", path: "/p/delta" }, { key: "p0", name: "aaa", path: "/p/aaa" }] });
  const proj = rows.filter((r) => r.kind === "project" || r.kind === "folder").map((r) => (r.kind === "folder" ? `folder:${r.id}` : `${(r as { depth: number }).depth}:${(r as { projectKey: string }).projectKey}`));
  expect(proj).toEqual(["folder:f1", "1:p3", "1:p1", "0:p2", "0:p0", "0:p4"]);
  const top = rows.find((r) => r.kind === "project" && r.projectKey === "p0")!;
  expect(top.kind === "project" && top.displayed).toEqual(["p2", "p0", "p4"]);
});

test("recent sort orders containers by latest activity", () => {
  const list = [sess("a", { project: "p1", updatedAt: 10 }), sess("b", { project: "p2", updatedAt: 50 }), sess("c", { project: "p3", updatedAt: 30 })];
  const rows = buildRows({ sessions: list, tree: emptyTree({ sort: "recent" }), projects });
  expect(rows.filter((r) => r.kind === "project").map((r) => (r as { projectKey: string }).projectKey)).toEqual(["p2", "p3", "p1"]);
});

test("collapsed rows hide their children and roll up the highest-priority status", () => {
  const list = [
    sess("a", { project: "p1", status: "idle" }),
    sess("b", { project: "p1", status: "needs-you" }),
    sess("c", { project: "p2", status: "running" }),
    sess("d", { project: "p2", status: "error" }),
  ];
  const tree = emptyTree({ folders: [{ id: "f1", name: "W", items: ["p1", "p2"] }], collapsed: { "project:p1": true } });
  const rows = buildRows({ sessions: list, tree, projects });
  expect(ids(rows)).toEqual(["f:f1", "p:p1", "p:p2", "s:c", "s:d", "p:p3", "e:p3"]);
  const p1 = rows.find((r) => r.kind === "project" && r.projectKey === "p1");
  expect(p1?.kind === "project" && p1.rolled?.key).toBe("waiting");
  const shut = buildRows({ sessions: list, tree: { ...tree, collapsed: { "folder:f1": true } }, projects });
  expect(ids(shut)).toEqual(["f:f1", "p:p3", "e:p3"]);
  const f = shut[0];
  expect(f?.kind === "folder" && f.rolled?.key).toBe("error");
});

test("active view puts groups with running or waiting sessions first, with a divider", () => {
  const list = [sess("a", { project: "p1", status: "idle" }), sess("b", { project: "p2", status: "idle" }), sess("c", { project: "p3", status: "running" })];
  const rows = buildRows({ sessions: list, tree: emptyTree({ view: "active" }), projects });
  expect(rows.filter((r) => r.kind === "project" || r.kind === "divider").map((r) => (r.kind === "divider" ? "-" : (r as { projectKey: string }).projectKey))).toEqual(["p3", "-", "p1", "p2"]);
  const calm = buildRows({ sessions: [sess("a", { status: "idle" })], tree: emptyTree({ view: "active" }), projects: projects.slice(0, 1) });
  expect(calm.some((r) => r.kind === "divider")).toBe(false);
});

test("split nodes: one per account, labelled by email, then folder, then default", () => {
  const accounts: AgentAccount[] = [
    { id: "a1", dir: "/home/.claude", label: "Main", email: "zed@x.io", isDefault: true, pending: false },
    { id: "a2", dir: "/home/.claude-work", label: "Work", email: null, isDefault: false, pending: false },
  ];
  const list = [sess("a", { account: "a1" }), sess("b", { account: "a2", foreign: true })];
  const rows = buildRows({ sessions: list, tree: emptyTree(), projects: projects.slice(0, 1), accounts, shareProjects: false, showOwner: true });
  const nodes = rows.filter((r) => r.kind === "project");
  expect(nodes.map((r) => (r as { node: string }).node)).toEqual(["p1\u0000a2", "p1\u0000a1"]);
  expect(nodes.map((r) => (r as { suffix?: string }).suffix)).toEqual([".claude-work", "zed@x.io"]);
  const foreign = rows.find((r) => r.kind === "session" && r.id === "b");
  expect(foreign?.kind === "session" && foreign.owner).toBe("Work");
  const shared = buildRows({ sessions: list, tree: emptyTree(), projects: projects.slice(0, 1), accounts });
  expect(shared.filter((r) => r.kind === "project")).toHaveLength(1);
});

test("owner shows the email part before @ and only with 2+ accounts", () => {
  const accounts: AgentAccount[] = [
    { id: "a1", dir: "/c1", label: "One", email: "one@x.io", isDefault: true, pending: false },
    { id: "a2", dir: "/c2", label: "Two", email: "two@x.io", isDefault: false, pending: false },
  ];
  const list = [sess("b", { account: "a2", foreign: true })];
  const one = buildRows({ sessions: list, tree: emptyTree(), projects, accounts: accounts.slice(0, 1), showOwner: true }).find((r) => r.kind === "session");
  expect(one?.kind === "session" && one.owner).toBeUndefined();
  const two = buildRows({ sessions: list, tree: emptyTree(), projects, accounts, showOwner: true }).find((r) => r.kind === "session");
  expect(two?.kind === "session" && two.owner).toBe("two");
  const off = buildRows({ sessions: list, tree: emptyTree(), projects, accounts }).find((r) => r.kind === "session");
  expect(off?.kind === "session" && off.owner).toBeUndefined();
});

test("pin marks come through on session rows", () => {
  const rows = buildRows({ sessions: [sess("a", { pinned: "top" }), sess("b", { pinned: "bottom" }), sess("c")], tree: emptyTree({ sort: "recent" }), projects });
  expect(rows.filter((r) => r.kind === "session").map((r) => (r as { pin: string | null }).pin)).toEqual(["top", null, "bottom"]);
});

test("status labels, elapsed and the tooltip", () => {
  expect(statusLabel(sess("a", { status: "running" }))).toBe("Working");
  expect(statusLabel(sess("a", { status: "running", agentsOnly: true }))).toBe("Waiting on agents");
  expect(statusLabel(sess("a", { status: "idle", shellOnly: true }))).toBe("Shell running");
  expect(statusLabel(sess("a", { status: "exited", exitCode: 3 }))).toBe("Exited (code 3)");
  expect(statusLabel(sess("a", { status: "exited" }))).toBe("Exited (code ?)");
  expect(elapsed(30_000)).toBe("just now");
  expect(elapsed(5 * 60_000)).toBe("5 min");
  expect(elapsed(3 * 3600_000)).toBe("3 h");
  expect(elapsed(2 * 86400_000)).toBe("2 d");
  expect(statusTip(sess("a", { status: "error", live: true, errorMessage: "boom", statusSince: 1 }), 120_001)).toBe("Error · 2 min · boom");
});

function rowsFor(list: AgentSessionView[], tree = emptyTree()): TreeRow[] {
  return buildRows({ sessions: list, tree, projects });
}

test("drop of a session on another moves it by repeated neighbour swaps", () => {
  const rows = rowsFor([sess("a", { updatedAt: 3 }), sess("b", { updatedAt: 2 }), sess("c", { updatedAt: 1 })], emptyTree({ sort: "recent" }));
  const down = dropPatches(rows, "s:a", "s:c", "normal");
  expect(down).toEqual({
    patches: [
      { op: "move", kind: "session", id: "a", dir: 1, displayed: ["a", "b", "c"] },
      { op: "move", kind: "session", id: "a", dir: 1, displayed: ["b", "a", "c"] },
    ],
  });
  const up = dropPatches(rows, "s:c", "s:b", "normal");
  expect(up).toEqual({ patches: [{ op: "move", kind: "session", id: "c", dir: -1, displayed: ["a", "b", "c"] }] });
});

test("drop rules: other project, same row, active view", () => {
  const rows = rowsFor([sess("a"), sess("x", { project: "p2" })]);
  expect(dropPatches(rows, "s:a", "s:x", "normal")).toBeNull();
  expect(dropPatches(rows, "s:a", "s:a", "normal")).toBeNull();
  expect(dropPatches(rows, "s:a", "p:p2", "normal")).toBeNull();
  expect(dropPatches(rows, "s:a", "s:x", "active")).toEqual({ error: "activeView" });
});

test("drop of a project on a project or a folder", () => {
  const tree = emptyTree({ folders: [{ id: "f1", name: "W", items: ["p3"] }] });
  const rows = rowsFor([], tree);
  expect(dropPatches(rows, "p:p1", "p:p2", "normal")).toEqual({ patches: [{ op: "move", kind: "project", id: "p1", dir: 1, displayed: ["p1", "p2"] }] });
  expect(dropPatches(rows, "p:p1", "f:f1", "normal")).toEqual({ patches: [{ op: "moveToFolder", keys: ["p1"], folder: "f1" }] });
  expect(dropPatches(rows, "p:p3", "f:f1", "normal")).toBeNull();
  expect(dropPatches(rows, "p:p3", "p:p1", "normal")).toBeNull();
});

test("drop of a folder on a folder", () => {
  const tree = emptyTree({
    folders: [
      { id: "f1", name: "A", items: [] },
      { id: "f2", name: "B", items: [] },
    ],
  });
  const rows = rowsFor([], tree);
  expect(dropPatches(rows, "f:f2", "f:f1", "normal")).toEqual({ patches: [{ op: "move", kind: "folder", id: "f2", dir: -1, displayed: ["f1", "f2"] }] });
});
