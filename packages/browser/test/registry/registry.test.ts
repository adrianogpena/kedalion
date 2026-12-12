import { describe, expect, test } from "bun:test";
import { createRegistry } from "../../src/registry/registry";
import type { TabRecord } from "../../src/types";

function setup(max = 3) {
  let time = 1000;
  const live = new Set<string>(["A", "B"]);
  const titles: Record<string, string> = { A: "Alpha", B: "Beta", E: "Echo" };
  const reg = createRegistry({
    maxTabs: () => max,
    now: () => ++time,
    isLaunchLive: (id) => live.has(id),
    titleOf: (id) => titles[id],
  });
  let n = 0;
  const add = (owner: string, url = `https://x/${++n}`, extra: Partial<TabRecord> = {}) =>
    reg.add({ targetId: `T${n}`, url, title: "", loading: false, canGoBack: false, canGoForward: false, owner, openedBy: "mcp", pinned: null, ...extra });
  return { reg, add, live };
}

function code(fn: () => unknown): { code: string; message: string; kind: string } {
  try {
    fn();
  } catch (e) {
    const err = e as { code: string; message: string; kind: string };
    return { code: err.code, message: err.message, kind: err.kind };
  }
  throw new Error("did not throw");
}

describe("ids", () => {
  test("monotonic from t1, never reused, reset restarts", () => {
    const { reg, add } = setup();
    expect(add("A").id).toBe("t1");
    const t2 = add("A");
    reg.remove(t2.id);
    expect(add("A").id).toBe("t3");
    reg.reset();
    expect(reg.list()).toEqual([]);
    expect(add("A").id).toBe("t1");
  });
  test("byTarget and update", () => {
    const { reg, add } = setup();
    const t = add("A");
    expect(reg.byTarget(t.targetId)?.id).toBe("t1");
    expect(reg.update("t1", { title: "x" })?.title).toBe("x");
    expect(reg.update("t9", { title: "x" })).toBeUndefined();
  });
});

describe("resolve", () => {
  test.each([
    ["session unknown id", "A", "t9", "read", undefined, "unknown_tab", "Unknown tab: t9. Use browser_tabs to list the tabs."],
    ["session no tab", "B", undefined, "act", undefined, "no_tab", "you have no tab; use browser_open"],
    ["anonymous act without tab", null, undefined, "act", "t1", "invalid_args", "pass tab=<id> (calls without a session id must name the tab)"],
    ["anonymous read no active", null, undefined, "read", undefined, "no_tab", "you have no tab; use browser_open"],
    ["empty caller is anonymous", "", undefined, "act", "t1", "invalid_args", "pass tab=<id> (calls without a session id must name the tab)"],
  ] as const)("%s", (_n, caller, tab, kind, active, c, msg) => {
    const { reg, add } = setup();
    add("A");
    const e = code(() => reg.resolve(caller, tab, kind, active));
    expect(e.code).toBe(c);
    expect(e.message).toBe(msg);
  });
  test("kinds", () => {
    const { reg } = setup();
    expect(code(() => reg.resolve("A", "t1", "read", undefined)).kind).toBe("notfound");
    expect(code(() => reg.resolve(null, undefined, "act", undefined)).kind).toBe("invalid");
  });
  test("anonymous read falls back to active tab", () => {
    const { reg, add } = setup();
    add("A");
    expect(reg.resolve(null, undefined, "read", "t1").id).toBe("t1");
  });
  test("default tab is the caller's most recently used, and touches lastUsedAt", () => {
    const { reg, add } = setup();
    const a1 = add("A");
    const a2 = add("A");
    add("B");
    expect(reg.resolve("A", undefined, "act", undefined).id).toBe(a2.id);
    const before = a1.lastUsedAt;
    reg.resolve("A", a1.id, "read", undefined);
    expect(a1.lastUsedAt).toBeGreaterThan(before);
    expect(reg.resolve("A", undefined, "act", undefined).id).toBe(a1.id);
  });
  test("a given id may be another owner's tab", () => {
    const { reg, add } = setup();
    add("A");
    expect(reg.resolve("B", "t1", "act", undefined).owner).toBe("A");
  });
});

describe("planOpen", () => {
  test("under the limit opens new; without newTab reuses own tab", () => {
    const { reg, add } = setup(5);
    expect(reg.planOpen("A", {})).toEqual({ action: "new" });
    const t = add("A");
    expect(reg.planOpen("A", {})).toEqual({ action: "reuse", id: t.id });
    expect(reg.planOpen("A", { newTab: true })).toEqual({ action: "new" });
  });
  test("user and link opens are always new", () => {
    const { reg, add } = setup(1);
    add("A");
    expect(reg.planOpen("user", {})).toEqual({ action: "new" });
    expect(reg.planOpen("A", { openedBy: "link" })).toEqual({ action: "new" });
  });
  test("at the limit newTab reuses own oldest unpinned tab, never another live session's", () => {
    const { reg, add } = setup(3);
    const a1 = add("A");
    add("B");
    const a2 = add("A");
    reg.update(a1.id, { pinned: "A" });
    expect(reg.planOpen("A", { newTab: true })).toEqual({ action: "reuse", id: a2.id });
  });
  test("at the limit, all own tabs pinned gives tabs_pinned", () => {
    const { reg, add } = setup(2);
    add("A", undefined, { pinned: "A" });
    add("B");
    const e = code(() => reg.planOpen("A", { newTab: true }));
    expect(e.code).toBe("tabs_pinned");
    expect(e.message).toBe("All 1 tabs are pinned (limit 2). Unpin or close one with browser_tabs, then try again.");
    expect(code(() => reg.planOpen("A", {})).code).toBe("tabs_pinned");
  });
  test("under the limit with all own pinned opens new", () => {
    const { reg, add } = setup(5);
    add("A", undefined, { pinned: "A" });
    expect(reg.planOpen("A", {})).toEqual({ action: "new" });
  });
  test("first tab at the limit: blank without live owner, then ended launch, else new", () => {
    const { reg, add, live } = setup(4);
    add("B");
    add("user", "https://u/");
    const dead = add("E");
    const blankLive = add("B", "about:blank");
    expect(reg.planOpen("A", {})).toEqual({ action: "reuse", id: dead.id });
    const anonBlank = add("anonymous", "about:blank");
    reg.remove(blankLive.id);
    reg.remove(dead.id);
    add("B");
    expect(reg.planOpen("A", {})).toEqual({ action: "reuse", id: anonBlank.id });
    reg.remove(anonBlank.id);
    add("B");
    expect(live.has("E")).toBe(false);
    expect(reg.planOpen("A", {})).toEqual({ action: "new" });
  });
  test("user blank tab and pinned tabs are never taken", () => {
    const { reg, add } = setup(2);
    add("user", "about:blank");
    add("E", undefined, { pinned: "E" });
    expect(reg.planOpen("A", {})).toEqual({ action: "new" });
  });
  test("user tabs count toward the limit but never block a first tab", () => {
    const { reg, add } = setup(2);
    add("user");
    add("user");
    expect(reg.planOpen("A", {})).toEqual({ action: "new" });
  });
  test("anonymous tabs are taken by a session at the limit", () => {
    const { reg, add } = setup(1);
    const t = add("anonymous", "about:blank");
    expect(reg.planOpen("A", {})).toEqual({ action: "reuse", id: t.id });
  });
});

describe("close and pin", () => {
  test("assertCanClose", () => {
    const { reg, add } = setup();
    const a = add("A");
    const u = add("user");
    const e = code(() => reg.assertCanClose("B", a, false));
    expect(e.code).toBe("not_owner");
    expect(e.kind).toBe("forbidden");
    expect(e.message).toBe("tab t1 belongs to Alpha; pass force=true only when the user asked");
    expect(code(() => reg.assertCanClose("A", u, false)).message).toBe("tab t2 belongs to user; pass force=true only when the user asked");
    expect(() => reg.assertCanClose("B", a, true)).not.toThrow();
    expect(() => reg.assertCanClose("A", a, false)).not.toThrow();
    expect(() => reg.assertCanClose("user", a, false)).not.toThrow();
  });
  test("pinned tab needs force to close", () => {
    const { reg, add } = setup();
    const a = add("A", undefined, { pinned: "A" });
    expect(code(() => reg.assertCanClose("A", a, false)).code).toBe("invalid_args");
    expect(() => reg.assertCanClose("A", a, true)).not.toThrow();
  });
  test("setPin lease, not_owner, force, user pin, unknown", () => {
    const { reg, add } = setup();
    add("A");
    expect(reg.setPin("A", "t1", true, false).pinned).toBe("A");
    expect(reg.setPin("A", "t1", false, false).pinned).toBeNull();
    expect(code(() => reg.setPin("B", "t1", true, false)).code).toBe("not_owner");
    expect(reg.setPin("B", "t1", true, true).pinned).toBe("B");
    expect(reg.setPin("user", "t1", true, false).pinned).toBe("user");
    expect(code(() => reg.setPin("A", "t7", true, false)).code).toBe("unknown_tab");
  });
  test("launchEnded ends its pins only; tabs stay and show ended owner", () => {
    const { reg, add, live } = setup();
    add("A", undefined, { pinned: "A" });
    add("B", undefined, { pinned: "B" });
    add("user", undefined, { pinned: "user" });
    live.delete("A");
    reg.launchEnded("A");
    expect(reg.list().map((r) => r.pinned)).toEqual([null, "B", "user"]);
    expect(reg.list()).toHaveLength(3);
    expect(reg.ownerLabel(reg.get("t1")!)).toBe("ended: Alpha");
  });
});

describe("stale and ownerLabel", () => {
  test("blank, duplicate, ended session; pinned and active kept", () => {
    const { reg, add, live } = setup(10);
    add("A", "https://a/");
    add("A", "https://a/");
    add("A", "about:blank");
    add("E", "https://e/");
    add("A", "https://p/", { pinned: "A" });
    add("A", "https://p/");
    live.add("E");
    expect(reg.stale(undefined)).toEqual([
      { id: "t2", reason: "duplicate of t1" },
      { id: "t3", reason: "blank" },
      { id: "t6", reason: "duplicate of t5" },
    ]);
    live.delete("E");
    expect(reg.stale("t2")).toEqual([
      { id: "t1", reason: "duplicate of t2" },
      { id: "t3", reason: "blank" },
      { id: "t4", reason: "ended session" },
      { id: "t6", reason: "duplicate of t5" },
    ]);
  });
  test("loading blank tab is not stale", () => {
    const { reg, add } = setup();
    add("A", "about:blank", { loading: true });
    expect(reg.stale(undefined)).toEqual([]);
  });
  test("ownerLabel", () => {
    const { reg, add } = setup();
    expect(reg.ownerLabel(add("A"))).toBe("Alpha");
    expect(reg.ownerLabel(add("user"))).toBe("user");
    expect(reg.ownerLabel(add("anonymous"))).toBe("anonymous");
    expect(reg.ownerLabel(add("E"))).toBe("ended: Echo");
    expect(reg.ownerLabel(add("Z"))).toBe("ended: Z");
  });
  test("ownerInfo: text without the prefix and the ended flag, none for user", () => {
    const { reg, add } = setup();
    expect(reg.ownerInfo(add("A"))).toEqual({ text: "Alpha", ended: false });
    expect(reg.ownerInfo(add("user"))).toBeUndefined();
    expect(reg.ownerInfo(add("anonymous"))).toEqual({ text: "anonymous", ended: false });
    expect(reg.ownerInfo(add("E"))).toEqual({ text: "Echo", ended: true });
    expect(reg.ownerInfo(add("Z"))).toEqual({ text: "Z", ended: true });
  });
});
