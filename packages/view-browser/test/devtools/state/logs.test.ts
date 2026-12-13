import { describe, expect, test } from "bun:test";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../../ui/src/core/rpc";
import { createLogBook } from "../../../src/devtools/logs";
import { fakeCtx, tick, type FakeCtxOverrides } from "../../state/fakes";

const tab = (id: string): BrowserTabInfo => ({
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
});

function setup(overrides: FakeCtxOverrides = {}) {
  const f = fakeCtx(overrides);
  const logs = createLogBook(f.ctx);
  const show = (id: string) => f.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: id });
  const entry = (tabId: string, id: number, level = "log") => f.push({ type: "console", tab: tabId, entry: { id, ts: id, level, text: `m${id}`, args: [] } });
  const request = (tabId: string, id: number, done = false) =>
    f.push({ type: "network", tab: tabId, entry: { id, requestId: `r${id}`, method: "GET", url: `http://x/${id}`, size: 0, done } });
  show("a");
  return { f, logs, show, entry, request };
}

describe("log book", () => {
  test("setActive asks for both logs and off empties them", async () => {
    const { f, logs, entry, request } = setup();
    logs.setActive(true);
    expect(f.stream.sent.at(-1)).toEqual({ type: "panes", console: true, network: true });
    entry("a", 1);
    request("a", 1);
    await tick();
    expect(logs.console.get().length).toBe(1);
    logs.setActive(false);
    expect(f.stream.sent.at(-1)).toEqual({ type: "panes", console: false, network: false });
    expect(logs.console.get()).toEqual([]);
    expect(logs.network.get()).toEqual([]);
    entry("a", 2);
    await tick();
    expect(logs.console.get()).toEqual([]);
  });

  test("a burst is one update, upserted by id, for the shown tab only", async () => {
    const { logs, entry, request } = setup();
    logs.setActive(true);
    let updates = 0;
    logs.network.subscribe(() => updates++);
    request("a", 1);
    request("a", 2);
    request("b", 3);
    request("a", 1, true);
    entry("a", 1, "error");
    entry("a", 2);
    entry("b", 3, "error");
    await tick();
    expect(updates).toBe(1);
    expect(logs.network.get().map((e) => [e.id, e.done])).toEqual([[1, true], [2, false]]);
    expect(logs.console.get().map((e) => e.id)).toEqual([1, 2]);
    expect(logs.errorCount.get()).toBe(1);
  });

  test("logsCleared and a tab change empty the lists", async () => {
    const { f, logs, show, entry, request } = setup();
    logs.setActive(true);
    entry("a", 1);
    request("a", 1);
    await tick();
    f.push({ type: "logsCleared", tab: "b", kind: "console" });
    f.push({ type: "logsCleared", tab: "a", kind: "console" });
    request("a", 2);
    await tick();
    expect(logs.console.get()).toEqual([]);
    expect(logs.network.get().length).toBe(2);
    show("b");
    expect(logs.network.get()).toEqual([]);
  });

  test("lists are capped, dropping the oldest", async () => {
    const { logs, entry, request } = setup();
    logs.setActive(true);
    for (let i = 1; i <= 2001; i++) entry("a", i);
    for (let i = 1; i <= 1001; i++) request("a", i);
    await tick();
    expect(logs.console.get().length).toBe(2000);
    expect(logs.console.get()[0]!.id).toBe(2);
    expect(logs.network.get().length).toBe(1000);
    expect(logs.network.get()[0]!.id).toBe(2);
  });

  test("preserve follows the server per tab; clear and setPreserve call the routes", async () => {
    const { f, logs, show } = setup();
    await logs.setPreserve(true);
    expect(f.calls.at(-1)).toEqual({ name: "logs.preserve", input: { tab: "a", kind: "console", on: true } });
    expect(logs.preserve.get()).toBe(false);
    f.push({ type: "preserve", tab: "a", on: true });
    expect(logs.preserve.get()).toBe(true);
    show("b");
    expect(logs.preserve.get()).toBe(false);
    show("a");
    expect(logs.preserve.get()).toBe(true);
    await logs.clear("network");
    expect(f.calls.at(-1)).toEqual({ name: "logs.clear", input: { tab: "a", kind: "network" } });
  });

  test("a refusal goes to notice, a failure to error", async () => {
    const { f, logs } = setup({
      replies: {
        "logs.clear": () => {
          throw new RpcError(404, "notfound", "noTab", "No such tab.");
        },
        "logs.preserve": () => {
          throw new RpcError(500, "internal", "x", "Broken.");
        },
      },
    });
    await logs.clear("console");
    await logs.setPreserve(true);
    expect(f.notices).toEqual(["No such tab."]);
    expect(f.errors).toEqual(["Broken."]);
  });

  test("dispose stops the panes and listening", async () => {
    const { f, logs, entry } = setup();
    logs.setActive(true);
    logs.dispose();
    expect(f.stream.sent.at(-1)).toEqual({ type: "panes", console: false, network: false });
    entry("a", 1);
    await tick();
    expect(logs.console.get()).toEqual([]);
  });
});
