import { describe, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../ui/src/core/rpc";
import { fakeCtx, tick } from "./fakes";

const tab = (id: string, extra: Partial<BrowserTabInfo> = {}): BrowserTabInfo => ({
  id,
  targetId: `t-${id}`,
  url: "https://a.test/",
  title: id,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "user",
  openedBy: "user",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
  ...extra,
});

describe("store", () => {
  test("tabs message sets tabs, active and activeTab", () => {
    const f = fakeCtx();
    f.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "b" });
    expect(f.ctx.store.tabs.get().length).toBe(2);
    expect(f.ctx.store.activeId.get()).toBe("b");
    expect(f.ctx.store.activeTab.get()?.id).toBe("b");
  });

  test("dialogs: set by message, removed by answerDialog, closed tab, or tab without dialog flag", () => {
    const f = fakeCtx();
    const s = f.ctx.store;
    f.push({ type: "tabs", tabs: [tab("a"), tab("b"), tab("c")], active: "a" });
    for (const id of ["a", "b", "c"]) f.push({ type: "dialog", tab: id, kind: "alert", message: id });
    expect(s.dialogs.get().size).toBe(3);
    f.push({ type: "tabs", tabs: [tab("a", { dialog: true }), tab("b")], active: "a" });
    expect([...s.dialogs.get().keys()]).toEqual(["a"]);
    const before = s.dialogs.get();
    s.answerDialog("a", true, "x");
    expect(s.dialogs.get().size).toBe(0);
    expect(s.dialogs.get()).not.toBe(before);
    expect(f.stream.sent.at(-1)).toEqual({ type: "dialogAnswer", tab: "a", accept: true, text: "x" });
  });

  test("paused and emulation maps follow messages and closed tabs", () => {
    const f = fakeCtx();
    const s = f.ctx.store;
    f.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "a" });
    f.push({ type: "paused", tab: "a", paused: true, reason: "breakpoint" });
    f.push({ type: "paused", tab: "b", paused: true });
    f.push({ type: "emulation", tab: "a", emulation: { preset: "phone" } });
    expect(s.paused.get().get("a")).toBe("breakpoint");
    expect(s.paused.get().has("b")).toBe(true);
    f.push({ type: "paused", tab: "b", paused: false });
    expect(s.paused.get().has("b")).toBe(false);
    f.push({ type: "tabs", tabs: [tab("b")], active: "b" });
    expect(s.paused.get().size).toBe(0);
    expect(s.emulation.get().size).toBe(0);
    f.push({ type: "tabs", tabs: [tab("a")], active: "a" });
    f.push({ type: "emulation", tab: "a", emulation: { preset: "phone" } });
    f.push({ type: "emulation", tab: "a", emulation: null });
    expect(s.emulation.get().size).toBe(0);
  });

  test("transient messages reach on() listeners only", () => {
    const f = fakeCtx();
    const seen: string[] = [];
    const off = f.ctx.store.on("notice", (m) => seen.push(m.text));
    f.push({ type: "notice", text: "Downloading a" });
    off();
    f.push({ type: "notice", text: "later" });
    expect(seen).toEqual(["Downloading a"]);
  });

  test("log messages are transient", () => {
    const f = fakeCtx();
    const seen: unknown[] = [];
    f.ctx.store.on("logsCleared", (m) => seen.push(m.kind));
    f.ctx.store.on("preserve", (m) => seen.push(m.on));
    f.push({ type: "logsCleared", tab: "a", kind: "network" });
    f.push({ type: "preserve", tab: "a", on: true });
    expect(seen).toEqual(["network", true]);
  });

  test("favorites load, optimistic set, revert on error", async () => {
    let fail = false;
    const f = fakeCtx({
      replies: {
        "favorites.get": { favorites: ["https://a.test/"] },
        "favorites.set": () => {
          if (fail) throw new RpcError(400, "invalid", "badRequest", "bad");
          return { ok: true };
        },
      },
    });
    await tick();
    const s = f.ctx.store;
    expect(s.favorites.get()).toEqual(["https://a.test/"]);
    const p = s.setFavorites(["https://b.test/"]);
    expect(s.favorites.get()).toEqual(["https://b.test/"]);
    expect(await p).toBe(true);
    fail = true;
    const p2 = s.setFavorites(["https://c.test/"]);
    expect(s.favorites.get()).toEqual(["https://c.test/"]);
    expect(await p2).toBe(false);
    expect(s.favorites.get()).toEqual(["https://b.test/"]);
  });

  test("status loads, and a browserUnavailable ticket error sets the failed status", async () => {
    const f = fakeCtx();
    await tick();
    expect(f.ctx.store.status.get()?.state).toBe("running");
    f.stream.pushTicketError(new RpcError(500, "internal", "browserUnavailable", "The browser is not running"));
    expect(f.ctx.store.status.get()).toEqual({ state: "failed", error: "The browser is not running" });
  });

  test("status refreshes when the stream opens again", async () => {
    const f = fakeCtx();
    await tick();
    f.stream.setState("disconnected");
    f.stream.setState("open");
    await tick();
    expect(f.calls.filter((c) => c.name === "status").length).toBe(2);
  });
});

describe("ctx.openText", () => {
  test("navigates the active tab, opens a new one without or with newTab", async () => {
    const f = fakeCtx();
    await f.ctx.openText("a.test");
    expect(f.calls.at(-1)).toEqual({ name: "tabs.open", input: { url: "a.test", activate: true } });
    f.push({ type: "tabs", tabs: [tab("a")], active: "a" });
    await f.ctx.openText("b.test");
    expect(f.calls.at(-1)).toEqual({ name: "tabs.navigate", input: { id: "a", url: "b.test" } });
    await f.ctx.openText("c.test", { newTab: true });
    expect(f.calls.at(-1)?.name).toBe("tabs.open");
  });

  test("a refusal goes to notice, a failure to error, and it never rejects", async () => {
    let err: unknown;
    const f = fakeCtx({
      replies: {
        "tabs.open": () => {
          throw err;
        },
      },
    });
    err = new RpcError(400, "invalid", "badRequest", "Invalid request.");
    await f.ctx.openText("x");
    expect(f.notices).toEqual(["Invalid request."]);
    expect(f.errors).toEqual([]);
    err = new RpcError(500, "internal", "browserUnavailable", "The browser is not running");
    await f.ctx.openText("x");
    expect(f.errors).toEqual(["The browser is not running"]);
  });
});
