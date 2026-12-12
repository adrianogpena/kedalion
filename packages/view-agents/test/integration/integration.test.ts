import { afterAll, beforeAll, expect, test } from "bun:test";
import type { AgentSessionView, AgentsTree } from "@kedalion/contract/agents";
import { settingsPages, views } from "../../../ui/src/core/registry";
import { provide } from "../../../ui/src/core/services";
import { connect, disconnect } from "../../../ui/src/core/socket";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { registerAgentsView } from "../../src/index";
import { sess } from "../sidebar/fixtures";

useDom();

const tree: AgentsTree = { folders: [], topOrder: [], sessionOrder: {}, collapsed: {}, sort: "recent", view: "normal" };
const sessions: AgentSessionView[] = [
  sess("a", { title: "alpha one", updatedAt: 3000 }),
  sess("b", { title: "beta two", updatedAt: 2000 }),
  sess("c", { title: "gamma three", updatedAt: 1000 }),
];
const last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const fetched: Array<{ path: string; body: unknown }> = [];
let off: () => void = () => {};
let unmount: () => void = () => {};
let host: HTMLElement;

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of ["ResizeObserver", "IntersectionObserver"]) {
    g[name] = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  stubBrowser("http://127.0.0.1:27610/#/agents");
  installFakeWebSocket();
  provide("notify", { toast: () => {}, notice: () => {}, errorBar: () => {} });
  provide("ask", { confirm: async () => ({ ok: true }), file: async () => undefined });
  fakeFetch((call) => {
    fetched.push({ path: call.path, body: call.body });
    switch (call.path) {
      case "/api/socket.ticket":
        return json(200, { ticket: "t" });
      case "/api/config.get":
        return json(200, { config: {} });
      case "/api/config.schema":
        return json(200, { groups: [] });
      case "/api/agents.tree.get":
        return json(200, tree);
      case "/api/agents.tree.patch":
        return json(200, { ok: true, tree });
      case "/api/agents.projects.list":
        return json(200, { projects: [{ key: "p1", name: "alpha", path: "/p/alpha", position: 0 }] });
      case "/api/agents.accounts.list":
        return json(200, { accounts: [], active: "" });
      case "/api/agents.sessionState.patch":
        return json(200, { ok: true });
      case "/api/agents.trace":
        return json(200, { steps: [{ kind: "user", label: "hello there", detail: "hello there", ts: 1 }] });
      case "/api/terminal.open":
        return json(200, { session: "pty1", ticket: "t" });
      default:
        return json(200, {});
    }
  });
  disconnect();
  connect();
});

afterAll(() => {
  unmount();
  off();
  restoreFetch();
  restoreWebSocket();
});

const rowKeys = () => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].map((r) => r.dataset.key);
const row = (key: string) => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].find((r) => r.dataset.key === key)!;
const statusOf = (key: string) => row(key).querySelector("[data-status]")?.getAttribute("data-status");

test("the view registers, the initial frames render the tree, a status frame updates a row, a batch archive posts the route and a stopped session shows its transcript", async () => {
  off = registerAgentsView();
  const def = views.get().find((v) => v.id === "agents");
  expect(def?.icon).toBe("agents-pawns");
  for (const id of ["agents", "agents.usage", "agents.accounts"]) expect(settingsPages.get().some((p) => p.id === id)).toBe(true);

  host = document.createElement("div");
  document.body.append(host);
  await waitFor(() => FakeWebSocket.instances.length > 0);
  last().open();
  unmount = def!.mount(host);

  await flush();
  await waitFor(() => ["agents.sessions", "agents.status", "agents.usage", "agents.git", "agents.accountPrefs"].every((t) => last().sent.some((m) => m.op === "sub" && m.topic === t)));
  last().message({ topic: "agents.sessions", data: sessions });
  last().message({ topic: "agents.status", data: { a: "idle", b: "idle", c: "idle" } });
  last().message({ topic: "agents.git", data: {} });
  last().message({ topic: "agents.accountPrefs", data: {} });
  await waitFor(() => rowKeys().includes("s:a"));
  expect(rowKeys().filter((k) => k?.startsWith("s:"))).toEqual(["s:a", "s:b", "s:c"]);
  expect(statusOf("s:a")).toBe("idle");

  last().message({ topic: "agents.status", data: { a: "running", b: "idle", c: "idle" } });
  await waitFor(() => statusOf("s:a") === "running");
  expect(statusOf("s:b")).toBe("idle");

  row("s:b").click();
  row("s:c").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  await flush();
  const bar = host.querySelector<HTMLElement>(".ag-batch")!;
  await waitFor(() => !bar.hidden);
  const archive = [...bar.querySelectorAll("button")].find((b) => b.textContent === "Archive")!;
  archive.click();
  await waitFor(() => fetched.some((f) => f.path === "/api/agents.sessionState.patch"));

  row("s:b").click();
  await waitFor(() => host.querySelector(".ag-transcript") !== null);
  await waitFor(() => (host.querySelector(".ag-transcript")?.textContent ?? "").includes("hello there"));
  expect(fetched.some((f) => f.path === "/api/agents.trace" && (f.body as { sessionId: string }).sessionId === "b")).toBe(true);
});

test("unmount unsubscribes every agents topic and removes the view", async () => {
  const topics = [...new Set(last().sent.filter((m) => m.op === "sub" && String(m.topic).startsWith("agents.")).map((m) => m.topic))];
  expect(topics.length).toBeGreaterThan(0);
  unmount();
  unmount = () => {};
  await flush();
  for (const t of topics) expect(last().sent.some((m) => m.op === "unsub" && m.topic === t)).toBe(true);
  expect(host.querySelector(".ag-fill")).toBeNull();
});
