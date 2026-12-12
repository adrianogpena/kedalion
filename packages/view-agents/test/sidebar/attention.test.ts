import { expect, test } from "bun:test";
import { createCtx } from "../../src/ctx";
import { createAgentsStore } from "../../src/state/store";
import { isUnseenStatus, mountAttention, seenOnStamp, shownTarget, stampsOf } from "../../src/sidebar/attention";
import { sess } from "./fixtures";

test("shownTarget: only the selected session while focused and visible", () => {
  expect(shownTarget("a", true, true)).toBe("a");
  expect(shownTarget("a", false, true)).toBeNull();
  expect(shownTarget("a", true, false)).toBeNull();
  expect(shownTarget(undefined, true, true)).toBeNull();
});

test("isUnseenStatus marks done, error and exited", () => {
  expect(["done", "error", "exited"].every((s) => isUnseenStatus(s as never))).toBe(true);
  expect(["running", "needs-you", "idle", "stopped", "starting"].some((s) => isUnseenStatus(s as never))).toBe(false);
});

test("seenOnStamp: a new done stamp on the selected session while focused marks it seen", () => {
  const before = stampsOf([sess("a", { status: "running", statusSince: 1 })]);
  const after = [sess("a", { status: "done", statusSince: 2 })];
  expect(seenOnStamp(before, after, "a", true)).toBe("a");
  expect(seenOnStamp(before, after, "a", false)).toBeUndefined();
  expect(seenOnStamp(before, after, "b", true)).toBeUndefined();
});

test("seenOnStamp: an existing stamp (marked unread) is left alone, a newer one counts", () => {
  const before = stampsOf([sess("a", { status: "done", statusSince: 2 })]);
  expect(seenOnStamp(before, [sess("a", { status: "done", statusSince: 2 })], "a", true)).toBeUndefined();
  expect(seenOnStamp(before, [sess("a", { status: "done", statusSince: 9 })], "a", true)).toBe("a");
  expect(seenOnStamp(before, [sess("a", { status: "running", statusSince: 9 })], "a", true)).toBeUndefined();
});

function setup(sessions = [sess("a", { status: "done" }), sess("b", { status: "idle" })]) {
  const handlers: Record<string, (d: unknown) => void> = {};
  const sent: Array<{ name: string; input: unknown }> = [];
  const call = (async (name: string, input: unknown) => {
    sent.push({ name, input });
    if (name === "tree.get") return { folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "manual", view: "normal" };
    return { ok: true };
  }) as never;
  const store = createAgentsStore({
    onTopic: (n, fn) => {
      handlers[n] = fn;
      return () => {};
    },
    call,
  });
  handlers["agents.sessions"]!(sessions);
  const ctx = { ...createCtx(store), call };
  const state = { focused: true, visible: true };
  const target = new EventTarget();
  const stop = mountAttention(ctx, { isFocused: () => state.focused, isVisible: () => state.visible, target });
  sent.length = 0;
  return { ctx, handlers, sent, state, target, stop, store };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

test("selecting an unseen session sends seen then the shown report", async () => {
  const { ctx, sent, stop, store } = setup();
  ctx.focus.set({ kind: "session", id: "a" });
  await flush();
  expect(sent.map((s) => [s.name, s.input])).toEqual([
    ["seen", { sessionId: "a" }],
    ["shown", { sessionId: "a" }],
  ]);
  stop();
  store.dispose();
});

test("selecting a session without a mark only reports it; blur reports null, focus reports again", async () => {
  const { ctx, sent, state, target, stop, store } = setup();
  ctx.focus.set({ kind: "session", id: "b" });
  state.focused = false;
  target.dispatchEvent(new Event("blur"));
  state.focused = true;
  target.dispatchEvent(new Event("focus"));
  await flush();
  expect(sent.map((s) => [s.name, s.input])).toEqual([
    ["shown", { sessionId: "b" }],
    ["shown", { sessionId: null }],
    ["shown", { sessionId: "b" }],
  ]);
  stop();
  store.dispose();
});

test("a done stamp arriving on the shown session marks it seen; closing reports null", async () => {
  const { ctx, handlers, sent, stop, store } = setup();
  ctx.focus.set({ kind: "session", id: "b" });
  await flush();
  sent.length = 0;
  handlers["agents.sessions"]!([sess("a", { status: "done" }), sess("b", { status: "done", statusSince: 5 })]);
  stop();
  await flush();
  expect(sent.map((s) => [s.name, s.input])).toEqual([
    ["seen", { sessionId: "b" }],
    ["shown", { sessionId: null }],
  ]);
  store.dispose();
});
