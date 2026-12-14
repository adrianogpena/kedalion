import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { config, configError, schema } from "../../../ui/src/core/config";
import { connection, timing } from "../../../ui/src/core/internal";
import { registerView } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { provide } from "../../../ui/src/core/services";
import { mountKeys } from "../../../ui/src/keys";
import { mountSettings } from "../../../ui/src/settings";
import { waitFor as waitForIn } from "../../../ui/test/core/fakes";
import { BinSocket, boot, callsOf, host, installHarness, listeners, q, release, replies, sleep, tab, tick } from "./helpers";

installHarness();
setDefaultTimeout(20_000);
const waitFor = (cond: () => boolean): Promise<void> => waitForIn(cond, 5000);

const debounce = timing.uiStateDebounceMs;
let keys: (() => void) | undefined;

beforeAll(() => {
  timing.uiStateDebounceMs = 1;
  (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
});
afterAll(() => {
  timing.uiStateDebounceMs = debounce;
});
beforeEach(() => {
  keys = mountKeys(document.body);
});
afterEach(async () => {
  keys?.();
  keys = undefined;
  provide("ask", { confirm: async () => ({ ok: true }), file: async () => undefined });
  await sleep(10);
});

const f12 = (): void => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "F12", code: "F12", bubbles: true, cancelable: true }));
const pane = (id: string): HTMLElement => q(`#br-dt-panel-${id}`);
const pick = (id: string): void => q(`#br-dt-tab-${id}`).click();
const rows = (): string[] => [...pane("network").querySelectorAll<HTMLElement>("tbody tr[data-key]")].map((tr) => tr.dataset.key!);
const badge = (): string | undefined => q("#br-dt-tab-console").querySelector(".nc-devtools-n")?.textContent ?? undefined;
const preserveBox = (id: string): HTMLInputElement => pane(id).querySelector("[data-preserve]") as HTMLInputElement;

const error = (s: BinSocket, on: string, id: number, text: string): void =>
  s.text({ type: "console", tab: on, entry: { id, ts: id, level: "error", text, args: [] } });
const request = (s: BinSocket, on: string, id: number, done = true): void =>
  s.text({ type: "network", tab: on, entry: { id, requestId: `r${id}`, method: "GET", url: `https://x.test/r${id}`, status: 200, size: 10, done } });

async function openDock(): Promise<BinSocket> {
  const s = await boot();
  await waitFor(() => callsOf("status").length > 0);
  await tick();
  f12();
  await waitFor(() => s.sent.some((m) => m.type === "panes"));
  return s;
}

test("F12 opens the dock, the logs follow the server and the active tab", async () => {
  const s = await openDock();
  expect(s.sent.filter((m) => m.type === "panes")).toEqual([{ type: "panes", console: true, network: true }]);
  expect(q(".nc-dock").hidden).toBe(false);

  pick("console");
  error(s, "a", 1, "boom one");
  await waitFor(() => badge() === "1");
  error(s, "a", 2, "boom two");
  await waitFor(() => badge() === "2");
  expect(pane("console").textContent).toContain("boom one");

  pick("network");
  request(s, "a", 1);
  await waitFor(() => rows().join() === "1");

  s.text({ type: "preserve", tab: "a", on: true });
  await waitFor(() => preserveBox("network").checked);
  expect(preserveBox("console").checked).toBe(true);

  s.text({ type: "logsCleared", tab: "a", kind: "console" });
  s.text({ type: "logsCleared", tab: "a", kind: "network" });
  await waitFor(() => rows().length === 0 && badge() === undefined);
  pick("console");
  await tick();
  expect(pane("console").textContent).not.toContain("boom");
  pick("network");

  request(s, "a", 2);
  await waitFor(() => rows().join() === "2");
  s.text({ type: "tabs", tabs: [tab("a"), tab("b")], active: "b" });
  await waitFor(() => rows().length === 0);
  expect(preserveBox("network").checked).toBe(false);
  request(s, "b", 5);
  await waitFor(() => rows().join() === "5");
});

test("a row opens its detail, the other panes load when shown and Clear all cookies asks", async () => {
  replies["/api/browser.network.detail"] = { detail: { requestHeaders: { accept: "*/*" }, responseHeaders: { "x-marker": "seen" } } };
  replies["/api/browser.network.ops"] = { ops: {} };
  replies["/api/browser.cookies.list"] = { cookies: [] };
  replies["/api/browser.storage.list"] = { origin: "https://a.test", local: [{ key: "token", value: "abc" }], session: [], indexedDb: [] };
  replies["/api/browser.rules.get"] = { rules: [] };
  const asked: unknown[] = [];
  let ok = false;
  provide("ask", { confirm: async (o: unknown) => (asked.push(o), { ok }), file: async () => undefined });
  const s = await openDock();

  pick("network");
  request(s, "a", 1);
  await waitFor(() => rows().join() === "1");
  const detail = pane("network").querySelector(".nc-devtools-detail") as HTMLElement;
  expect(detail.hidden).toBe(true);
  (pane("network").querySelector('tr[data-key="1"]') as HTMLElement).click();
  await waitFor(() => detail.textContent!.includes("x-marker"));
  expect(detail.hidden).toBe(false);
  expect(callsOf("network.detail")).toEqual([{ tab: "a", id: 1 }]);

  expect([callsOf("cookies.list"), callsOf("storage.list"), callsOf("rules.get")]).toEqual([[], [], []]);
  pick("cookies");
  await waitFor(() => callsOf("cookies.list").length === 1);
  pick("storage");
  await waitFor(() => pane("storage").textContent!.includes("token"));
  pick("rules");
  await waitFor(() => pane("rules").textContent!.includes("No rules."));
  pick("device");
  expect(pane("device").hidden).toBe(false);
  expect(pane("device").querySelector("form")).not.toBeNull();

  pick("cookies");
  const clearAll = pane("cookies").querySelector('[data-a="clearall"]') as HTMLElement;
  clearAll.click();
  await waitFor(() => asked.length === 1);
  await tick();
  expect(callsOf("cookies.clear")).toEqual([]);
  ok = true;
  clearAll.click();
  await waitFor(() => callsOf("cookies.clear").length === 1);
  expect(callsOf("cookies.clear")).toEqual([{ tab: "a", scope: "all" }]);
});

test("without the Chromium frontend Elements and Sources are hidden", async () => {
  replies["/api/browser.status"] = { state: "running", capabilities: { channel: "chrome", devtoolsFrontend: false, trace: true } };
  await openDock();
  expect(q("#br-dt-tab-elements")).toBeNull();
  expect(q("#br-dt-tab-sources")).toBeNull();
  expect(q("#br-dt-tab-console").getAttribute("aria-selected")).toBe("true");
  expect(callsOf("devtools.ticket")).toEqual([]);
});

test("with the Chromium frontend the frame gets its ticket url", async () => {
  const url = "/api/browser/devtools/inspector.html?ticket=one";
  replies["/api/browser.devtools.ticket"] = { url };
  const frames: (string | null)[] = [];
  const seen = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeName === "IFRAME") frames.push((n as Element).getAttribute("src"));
  });
  seen.observe(host, { childList: true, subtree: true });
  await openDock();
  expect(q("#br-dt-tab-elements").getAttribute("aria-selected")).toBe("true");
  expect(q("#br-dt-tab-sources")).not.toBeNull();
  await waitFor(() => frames.length > 0);
  seen.disconnect();
  expect(frames).toEqual([url]);
  expect(callsOf("devtools.ticket")).toEqual([{ tab: "a" }]);
});

test("closing the dock stops the logs and unmounting leaves no timer, listener or menu", async () => {
  replies["/api/browser.network.ops"] = { ops: {} };
  const warm = await openDock();
  pick("network");
  request(warm, "a", 1, false);
  await waitFor(() => rows().length === 1);
  release();
  await sleep(50);
  BinSocket.instances = [];

  const real = { setTimeout, clearTimeout, setInterval, clearInterval };
  const live = new Set<unknown>();
  Object.assign(globalThis, {
    setTimeout: (fn: (...a: unknown[]) => void, ms?: number) => {
      const id: unknown = real.setTimeout(() => {
        live.delete(id);
        fn();
      }, ms);
      live.add(id);
      return id;
    },
    clearTimeout: (id: never) => (live.delete(id), real.clearTimeout(id)),
    setInterval: (fn: () => void, ms?: number) => {
      const id = real.setInterval(fn, ms);
      live.add(id);
      return id;
    },
    clearInterval: (id: never) => (live.delete(id), real.clearInterval(id)),
  });
  try {
    const baseline = listeners.length;
    const s = await openDock();
    pick("network");
    request(s, "a", 1, false);
    await waitFor(() => rows().length === 1);

    q("[data-dock-close]").click();
    await waitFor(() => s.sent.some((m) => m.type === "panes" && m.console === false));
    expect(s.sent.filter((m) => m.type === "panes").at(-1)).toEqual({ type: "panes", console: false, network: false });
    expect(q(".nc-dock").hidden).toBe(true);

    f12();
    await waitFor(() => !q(".nc-dock").hidden);
    request(s, "a", 1, false);
    await waitFor(() => rows().length === 1);
    pane("network")
      .querySelector('tr[data-key="1"]')!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    expect(document.querySelector(".br-menu")).not.toBeNull();

    release();
    expect(document.querySelector(".br-menu")).toBeNull();
    expect(listeners.length).toBe(baseline);
    await sleep(1300);
    expect(live.size).toBe(0);
  } finally {
    Object.assign(globalThis, real);
  }
});

const field = (key: string, def: unknown, sch: Record<string, unknown>) => ({ key, label: key.split(".")[1]!, default: def, needsRestart: false, schema: sch });

test("the Browser and Links settings pages mount with their sections and scope lines", async () => {
  const shipped = { "view:dashboard": "external", "panel:tickets": "external" };
  const { registerBrowserView } = await import("../../src/index");
  connection.set("open");
  configError.set(undefined);
  config.set({});
  schema.set({
    groups: [
      {
        name: "browser",
        fields: [
          field("browser.knowledgeSites", [], { type: "array", items: { type: "string" } }),
          field("links.scopes", shipped, { type: "object", additionalProperties: { type: "string" } }),
        ],
      },
    ],
  });
  replies["/api/config.approvals.get"] = { unapproved: [] };
  replies["/api/browser.site.list"] = { origins: [] };
  const offDashboard = registerView({ id: "dashboard", title: "Dashboard", icon: "globe", mount: () => () => {} });
  const offBrowser = registerBrowserView({ panelKinds: () => [{ id: "tickets", title: "Tickets" }] });
  go("settings", { page: "browser" });
  const stop = mountSettings(host);
  try {
    await waitFor(() => callsOf("site.list").length > 0 && host.textContent!.includes("Site data"));
    expect(host.textContent).toContain("Site knowledge");
    expect(host.querySelector('[aria-label="Saved knowledge"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Site data"]')).not.toBeNull();

    go("settings", { page: "browser.links" });
    await waitFor(() => host.querySelector("[data-scope]") !== null);
    expect([...host.querySelectorAll<HTMLElement>("[data-scope]")].map((e) => e.dataset.scope)).toEqual(["view:dashboard", "panel:tickets"]);
    expect(host.querySelector('[aria-label="Site data"]')).toBeNull();
  } finally {
    stop();
    offBrowser();
    offDashboard();
    schema.set({ groups: [] });
  }
});
