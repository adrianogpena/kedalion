import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeClient, type FakeClient, type LaunchedBrowser } from "@kedalion/cdp";
import type { ToastInput } from "@kedalion/core";
import { openDb } from "@kedalion/platform/sqlite";
import { createSavedTabs } from "../../src/ext/g4";
import { createBrowserService, type ServiceHooks } from "../../src/ext/g5";
import type { BrowserConfig, BrowserEvent, BrowserServiceDeps } from "../../src/types";

interface Fake {
  browser: LaunchedBrowser;
  client: FakeClient;
  die(): void;
  stopped: () => number;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function harness(over: { settings?: Partial<BrowserConfig>; existing?: { id: string; url: string }[]; live?: (id: string) => boolean; httpBase?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "kd-g5-"));
  dirs.push(home);
  const downloads = join(home, "downloads");
  const db = openDb(":memory:");
  db.exec("create table runtime_state(key text primary key, value text, updated_at integer)");
  const fakes: Fake[] = [];
  const launches: string[] = [];
  const toasts: { view: string; toast: ToastInput }[] = [];
  const events: BrowserEvent[] = [];
  let clock = 1_000_000;
  let nextTarget = 1;
  const config: BrowserConfig = {
    maxTabs: 2,
    executable: "",
    home: "about:blank",
    hideAutomation: true,
    ignoreLocalCertErrors: false,
    agentTools: true,
    knowledgeSites: [],
    profiles: [],
    searchUrl: "https://example.test/?q={q}",
    ...over.settings,
  };
  const deps: BrowserServiceDeps = {
    db,
    home,
    downloadsDir: () => downloads,
    settings: () => config,
    isApproved: () => true,
    notify: (view, toast) => toasts.push({ view, toast }),
    log: { error() {}, warn() {}, info() {}, debug() {} },
    titleOf: (id) => `Session ${id}`,
    isLaunchLive: over.live ?? (() => true),
    now: () => clock,
  };
  const hooks: ServiceHooks = {
    executable: () => "fake-exe",
    lock: { pid: 1, now: () => clock, processAlive: () => false, processStartTime: () => 1 },
    findStale: () => [],
    copyDelayMs: 5,
    launch: async (opts) => {
      launches.push(opts.executable);
      let die = () => {};
      let stops = 0;
      const exited = new Promise<void>((r) => {
        die = r;
      });
      const client = createFakeClient({
        "Target.setDiscoverTargets": () => {
          for (const t of over.existing ?? []) client.emit("Target.targetCreated", { targetInfo: { targetId: t.id, type: "page", url: t.url, title: "" } });
          return {};
        },
        "Target.attachToTarget": (p) => ({ sessionId: `s-${p.targetId}` }),
        "Target.createTarget": () => ({ targetId: `x${nextTarget++}` }),
        "Page.getNavigationHistory": () => ({ currentIndex: 0, entries: [{ id: 1 }] }),
      });
      const browser = {
        channel: "pipe",
        capabilities: { channel: "pipe", devtoolsFrontend: true, trace: true },
        exited,
        ...(over.httpBase ? { httpBase: over.httpBase } : {}),
        stop: async () => {
          stops++;
        },
      } as unknown as LaunchedBrowser;
      fakes.push({ browser, client, die, stopped: () => stops });
      return browser;
    },
    connect: (b) => fakes.find((f) => f.browser === b)!.client,
  };
  const service = createBrowserService(deps, hooks);
  service.onEvent((e) => events.push(e));
  const saved = createSavedTabs(db, { debounceMs: 0 });
  return { service, fakes, launches, toasts, events, saved, home, db, advance: (ms: number) => (clock += ms), downloads, config };
}

const methods = (f: Fake) => f.client.calls.map((c) => c.method);

describe("start", () => {
  test("starts once for concurrent callers, in order, with zero tabs", async () => {
    const h = harness();
    expect(h.service.status().state).toBe("stopped");
    await Promise.all([h.service.ready(), h.service.ready(), h.service.ready()]);
    expect(h.launches).toEqual(["fake-exe"]);
    expect(h.service.status()).toEqual({ state: "running", capabilities: { channel: "pipe", devtoolsFrontend: false, trace: true } });
    expect(h.service.list()).toEqual([]);
    expect(existsSync(join(h.home, "browser-profile", "kedalion.lock"))).toBe(true);
    const m = methods(h.fakes[0]!);
    expect(m.indexOf("Target.setDiscoverTargets")).toBeLessThan(m.indexOf("Browser.setDownloadBehavior"));
    await h.service.ready();
    expect(h.launches).toHaveLength(1);
    expect(h.service.client()).toBeDefined();
    await h.service.stop();
  });

  test("devtoolsFrontend is true only with an httpBase", async () => {
    const h = harness({ httpBase: "http://127.0.0.1:9222" });
    await h.service.ready();
    expect(h.service.status().capabilities?.devtoolsFrontend).toBe(true);
    await h.service.stop();
  });

  test("notifyPaused emits the paused event and pausedInfo keeps the reason", async () => {
    const h = harness();
    await h.service.ready();
    let on = true;
    h.service.setPausedProbe(() => on);
    h.service.notifyPaused("a", true, "breakpoint");
    expect(h.events.at(-1)).toEqual({ type: "paused", tab: "a", paused: true, reason: "breakpoint" });
    expect(h.service.pausedInfo("a")).toEqual({ paused: true, reason: "breakpoint" });
    on = false;
    h.service.notifyPaused("a", false);
    expect(h.events.at(-1)).toEqual({ type: "paused", tab: "a", paused: false });
    expect(h.service.pausedInfo("a")).toEqual({ paused: false });
    await h.service.stop();
  });

  test("closes pre-existing blank tabs", async () => {
    const h = harness({ existing: [{ id: "a", url: "about:blank" }] });
    await h.service.ready();
    expect(h.service.list()).toEqual([]);
    expect(methods(h.fakes[0]!)).toContain("Target.closeTarget");
    await h.service.stop();
  });

  test("a held profile lock fails the start with the in-use text and leaves the lock alone", async () => {
    const h = harness();
    const profile = join(h.home, "browser-profile");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "kedalion.lock"), JSON.stringify({ pid: 5, startedAt: 7 }));
    const service = createBrowserService(
      { ...({} as BrowserServiceDeps), db: h.db, home: h.home, downloadsDir: () => h.downloads, settings: () => h.config, isApproved: () => true, notify() {}, log: { error() {}, warn() {}, info() {}, debug() {} }, titleOf: () => undefined, isLaunchLive: () => true, now: () => 1 },
      { executable: () => "x", lock: { pid: 1, now: () => 1, processAlive: () => true, processStartTime: () => 7 }, findStale: () => [] },
    );
    await expect(service.ready()).rejects.toThrow("in use by another Kedalion");
    expect(service.status().state).toBe("failed");
    expect(service.status().error).toContain("in use");
    expect(existsSync(join(profile, "kedalion.lock"))).toBe(true);
  });
});

describe("tabs", () => {
  test("open creates tabs owned by the caller, reuses at the limit, pins block", async () => {
    const h = harness();
    const a = await h.service.openTab("L1", "https://a.test");
    expect(a.reused).toBe(false);
    expect(a.tab).toMatchObject({ id: "t1", owner: "L1", openedBy: "mcp" });
    expect(h.service.active()).toBe("t1");
    const b = await h.service.openTab("L1", "https://b.test", { newTab: true });
    expect(b.tab.id).toBe("t2");
    const c = await h.service.openTab("L1", "https://c.test", { newTab: true });
    expect(c.reused).toBe(true);
    expect(h.service.list()).toHaveLength(2);
    h.service.pin("L1", "t1", true, false);
    h.service.pin("L1", "t2", true, false);
    await expect(h.service.openTab("L1", "https://d.test", { newTab: true })).rejects.toThrow("pinned");
    expect(h.service.resolveTab("L1", undefined, "read").owner).toBe("L1");
    expect(h.service.resolveTab("L2", "t1", "read").id).toBe("t1");
    await h.service.stop();
  });

  test("a local address loads through about:blank first", async () => {
    const h = harness();
    await h.service.openTab("L1", "http://localhost:3000/x");
    const f = h.fakes[0]!;
    const create = f.client.calls.find((c) => c.method === "Target.createTarget")!;
    expect(create.params.url).toBe("about:blank");
    expect(f.client.calls.find((c) => c.method === "Page.navigate")?.params.url).toBe("http://localhost:3000/x");
    await h.service.stop();
  });

  test("close checks ownership and removes the record; closeStale lists blank tabs", async () => {
    const h = harness({ settings: { maxTabs: 5 } });
    const a = await h.service.openTab("L1", "https://a.test");
    await expect(h.service.close("L2", a.tab.id, false)).rejects.toThrow();
    await h.service.close("L1", a.tab.id, false);
    expect(h.service.list()).toEqual([]);
    const events = h.events.filter((e) => e.type === "tabs");
    expect(events.length).toBeGreaterThan(0);
    await h.service.stop();
  });

  test("onTabAttach listeners get the registry id and per-tab events exist", async () => {
    const h = harness();
    const seen: string[] = [];
    h.service.onTabAttach((id) => void seen.push(id));
    const a = await h.service.openTab("L1", "https://a.test");
    expect(seen).toEqual(["t1"]);
    expect(h.service.events(a.tab.id)).toBeDefined();
    await h.service.close("L1", a.tab.id, false);
    expect(h.service.events(a.tab.id)).toBeUndefined();
    await h.service.stop();
  });

  test("a dialog blocks the guard until answered", async () => {
    const h = harness();
    const a = await h.service.openTab("L1", "https://a.test");
    h.fakes[0]!.client.emit("Page.javascriptDialogOpening", { type: "confirm", message: "Sure?", url: "x" }, "s-x1");
    expect(h.service.pendingDialog(a.tab.id)).toEqual({ kind: "confirm", message: "Sure?" });
    expect(() => h.service.guard(a.tab.id)).toThrow("dialog");
    await h.service.answerDialog(a.tab.id, true);
    expect(() => h.service.guard(a.tab.id)).not.toThrow();
    h.service.setPausedProbe((id) => id === a.tab.id);
    expect(() => h.service.guard(a.tab.id)).toThrow("paused");
    await h.service.stop();
  });
});

describe("tabInfos", () => {
  test("adds the owner label, the ended flag and no label for user tabs", async () => {
    let live = true;
    const h = harness({ settings: { maxTabs: 5 }, live: () => live });
    await h.service.openTab("L1", "https://a.test");
    await h.service.openTab("user", "https://b.test", { newTab: true });
    const [a, b] = h.service.tabInfos();
    expect(a!.label).toEqual({ text: "Session L1", ended: false });
    expect(b!.label).toBeUndefined();
    live = false;
    expect(h.service.tabInfos()[0]!.label).toEqual({ text: "Session L1", ended: true });
    expect(h.service.list()[0]).not.toHaveProperty("label");
    await h.service.stop();
  });

  test("a new and an answered dialog emit a tabs event with the dialog flag", async () => {
    const h = harness();
    const a = await h.service.openTab("L1", "https://a.test");
    const tabsEvents = () => h.events.filter((e): e is Extract<BrowserEvent, { type: "tabs" }> => e.type === "tabs");
    const before = tabsEvents().length;
    h.fakes[0]!.client.emit("Page.javascriptDialogOpening", { type: "confirm", message: "Sure?", url: "x" }, "s-x1");
    expect(tabsEvents().length).toBe(before + 1);
    expect(tabsEvents().at(-1)!.tabs[0]!.dialog).toBe(true);
    expect(h.service.tabInfos()[0]!.dialog).toBe(true);
    await h.service.answerDialog(a.tab.id, true);
    expect(tabsEvents().at(-1)!.tabs[0]!.dialog).toBeUndefined();
    await h.service.stop();
  });

  test("searchUrl comes from the settings", async () => {
    const h = harness();
    expect(h.service.searchUrl()).toBe("https://example.test/?q={q}");
  });
});

describe("closeStale only ended", () => {
  test("closes only ended-session tabs; without the option it also closes blank ones", async () => {
    let live = true;
    const h = harness({ settings: { maxTabs: 5 }, live: () => live });
    const a = await h.service.openTab("L1", "https://a.test");
    const blank = await h.service.openTab("user", "about:blank", { newTab: true });
    const c = await h.service.openTab("user", "https://c.test", { newTab: true });
    await h.service.activate(c.tab.id);
    live = false;
    expect(await h.service.closeStale({ only: "ended" })).toEqual([a.tab.id]);
    expect(await h.service.closeStale()).toEqual([blank.tab.id]);
    await h.service.stop();
  });
});

describe("restore", () => {
  test("reopens saved tabs with owners and pins, local hosts via about:blank, and activates the saved one", async () => {
    const h = harness({ existing: [{ id: "pre", url: "about:blank" }] });
    h.saved.schedule({
      tabs: [
        { url: "https://a.test", owner: "L1", pinned: "L1", openedBy: "mcp" },
        { url: "http://localhost:5000", owner: "user", pinned: null, openedBy: "user" },
      ],
      active: 1,
    });
    h.saved.flush();
    await h.service.restoreTabs();
    expect(h.service.status().state).toBe("running");
    const list = h.service.list();
    expect(list.map((t) => [t.owner, t.pinned, t.openedBy])).toEqual([
      ["L1", "L1", "mcp"],
      ["user", null, "user"],
    ]);
    expect(h.service.active()).toBe(list[1]!.id);
    const urls = h.fakes[0]!.client.calls.filter((c) => c.method === "Target.createTarget").map((c) => c.params.url);
    expect(urls).toEqual(["https://a.test", "about:blank"]);
    expect(methods(h.fakes[0]!)).toContain("Target.closeTarget");
    await h.service.stop();
  });

  test("restoreTabs without saved tabs starts nothing; clearSavedTabs drops them", async () => {
    const h = harness();
    await h.service.restoreTabs();
    expect(h.launches).toEqual([]);
    h.saved.schedule({ tabs: [{ url: "https://a.test", owner: "user", pinned: null, openedBy: "user" }], active: 0 });
    h.saved.flush();
    h.service.clearSavedTabs();
    await h.service.restoreTabs();
    expect(h.launches).toEqual([]);
  });

  test("a clean stop clears the saved tabs, closes the browser and removes the lock", async () => {
    const h = harness();
    await h.service.openTab("L1", "https://a.test");
    await new Promise((r) => setTimeout(r, 350));
    expect(h.saved.load()?.tabs).toHaveLength(1);
    await h.service.stop();
    expect(h.saved.load()).toBeUndefined();
    expect(h.fakes[0]!.stopped()).toBe(1);
    expect(existsSync(join(h.home, "browser-profile", "kedalion.lock"))).toBe(false);
    expect(h.service.status().state).toBe("stopped");
    await h.service.ready();
    expect(h.launches).toHaveLength(2);
    await h.service.stop();
  });

  test("a non-clean stop keeps the saved tabs", async () => {
    const h = harness();
    await h.service.openTab("L1", "https://a.test");
    await h.service.stop({ clean: false });
    expect(h.saved.load()?.tabs).toHaveLength(1);
  });
});

describe("death", () => {
  const settle = () => new Promise((r) => setTimeout(r, 30));

  test("relaunches with the tabs and owners, saying so", async () => {
    const h = harness();
    await h.service.openTab("L1", "https://a.test");
    h.service.pin("L1", "t1", true, false);
    h.fakes[0]!.die();
    await settle();
    expect(h.launches).toHaveLength(2);
    expect(h.service.status().state).toBe("running");
    expect(h.service.list().map((t) => [t.owner, t.pinned])).toEqual([["L1", "L1"]]);
    expect(h.events.some((e) => e.type === "notice" && e.text === "The browser restarted.")).toBe(true);
    await h.service.stop();
  });

  test("gives up after 3 deaths within 60 s and keeps the saved tabs", async () => {
    const h = harness();
    await h.service.openTab("L1", "https://a.test");
    h.fakes[0]!.die();
    await settle();
    h.fakes[1]!.die();
    await settle();
    expect(h.launches).toHaveLength(3);
    h.fakes[2]!.die();
    await settle();
    expect(h.launches).toHaveLength(3);
    expect(h.service.status().state).toBe("failed");
    expect(h.saved.load()?.tabs).toHaveLength(1);
    expect(h.events.some((e) => e.type === "error")).toBe(true);
    await h.service.ready();
    expect(h.launches).toHaveLength(4);
    expect(h.service.list()).toHaveLength(1);
    await h.service.stop();
  });
});

describe("toasts, warning, clipboard, site data", () => {
  test("waiting toast once per tab and reason within 5 minutes, not while the viewer shows the tab", async () => {
    const h = harness();
    h.service.notifyWaiting("t1", "dialog");
    h.service.notifyWaiting("t1", "dialog");
    h.service.notifyWaiting("t1", "login");
    expect(h.toasts).toHaveLength(2);
    expect(h.toasts[0]).toEqual({ view: "browser", toast: { body: "Claude is waiting for you in the Browser view", launch: "kedalion://view?id=browser" } });
    h.advance(4 * 60_000);
    h.service.notifyWaiting("t1", "dialog");
    expect(h.toasts).toHaveLength(2);
    h.advance(61_000);
    h.service.notifyWaiting("t1", "dialog");
    expect(h.toasts).toHaveLength(3);
    h.service.setViewerShows("t2");
    h.service.notifyWaiting("t2", "bot");
    expect(h.toasts).toHaveLength(3);
    h.service.setViewerShows(null);
    h.service.notifyWaiting("t2", "bot");
    expect(h.toasts).toHaveLength(4);
  });

  test("profile warning names other live sessions with tabs", async () => {
    const h = harness({ settings: { maxTabs: 5 } });
    await h.service.openTab("L1", "https://a.test");
    await h.service.openTab("L2", "https://b.test", { newTab: true });
    expect(h.service.profileWarning("L1")).toBe("Warning: affects the whole browser profile; other sessions with tabs: Session L2");
    expect(h.service.profileWarning("L2")).toContain("Session L1");
    await h.service.stop();
    const alone = harness();
    await alone.service.openTab("L1", "https://a.test");
    expect(alone.service.profileWarning("L1")).toBe("");
    await alone.service.stop();
  });

  test("clipboard sync reads once after the delay and publishes the text", async () => {
    const h = harness();
    await h.service.ready();
    const f = h.fakes[0]!;
    f.client.handlers["Target.createBrowserContext"] = () => ({ browserContextId: "ctx" });
    f.client.handlers["Target.createTarget"] = () => ({ targetId: "clip" });
    let value = "copied";
    f.client.handlers["Runtime.evaluate"] = (p) => ({ result: { value: String(p.expression).includes("t.value;") || p.expression === "document.querySelector('textarea').value" ? value : undefined } });
    h.service.scheduleClipboardSync();
    h.service.scheduleClipboardSync();
    await new Promise((r) => setTimeout(r, 60));
    const clips = h.events.filter((e) => e.type === "clipboard");
    expect(clips).toEqual([{ type: "clipboard", text: value }]);
    await h.service.stop();
  });

  test("an oversized Service Worker folder warns once at start; clearSiteData deletes and restarts", async () => {
    const h = harness();
    const sw = join(h.home, "browser-profile", "Default", "Service Worker");
    mkdirSync(sw, { recursive: true });
    writeFileSync(join(sw, "big.bin"), Buffer.alloc(2048));
    const service = createBrowserService(
      { db: h.db, home: h.home, downloadsDir: () => h.downloads, settings: () => h.config, isApproved: () => true, notify: (v, t) => h.toasts.push({ view: v, toast: t }), log: { error() {}, warn() {}, info() {}, debug() {} }, titleOf: () => undefined, isLaunchLive: () => true, now: () => 1 },
      {
        executable: () => "x",
        lock: { pid: 1, now: () => 1, processAlive: () => false, processStartTime: () => 1 },
        findStale: () => [],
        warnBytes: 1000,
        launch: async () => {
          const f = { exited: new Promise<void>(() => {}), stop: async () => {}, capabilities: { channel: "pipe", devtoolsFrontend: true, trace: true } } as unknown as LaunchedBrowser;
          return f;
        },
        connect: () => createFakeClient({ "Target.attachToTarget": (p) => ({ sessionId: `s-${p.targetId}` }) }),
      },
    );
    await service.ready();
    await new Promise((r) => setTimeout(r, 30));
    expect(h.toasts.map((t) => t.toast.body)).toEqual(["Browser Service Worker storage is 2.0 KB. Settings > Browser > Clear site data... frees it."]);
    const events: BrowserEvent[] = [];
    service.onEvent((e) => events.push(e));
    const res = await service.clearSiteData();
    expect(res.freedBytes).toBe(2048);
    expect(existsSync(sw)).toBe(false);
    expect(service.status().state).toBe("running");
    expect(events.some((e) => e.type === "notice" && e.text === "Cleared site data (2.0 KB freed).")).toBe(true);
    await service.stop();
  });
});

describe("log messages", () => {
  async function opened() {
    const h = harness();
    const a = await h.service.openTab("L1", "https://a.test");
    const id = a.tab.id;
    const emit = (method: string, params: unknown) => h.fakes[0]!.client.emit(method, params, "s-x1");
    const logs = h.service.events(id)!;
    const told = () => h.events.filter((e) => ["console", "network", "logsCleared", "preserve"].includes(e.type));
    return { h, id, emit, logs, told };
  }
  const request = (requestId: string) => ({ requestId, timestamp: 1, request: { url: `https://a.test/${requestId}`, method: "GET" } });

  test("a navigation tells both clears, then the kept document request", async () => {
    const { h, id, emit, told } = await opened();
    emit("Network.requestWillBeSent", request("old"));
    emit("Network.requestWillBeSent", request("L2"));
    const n = told().length;
    emit("Page.frameNavigated", { frame: { loaderId: "L2" } });
    const after = told().slice(n);
    expect(after.filter((e) => e.type === "logsCleared")).toEqual([
      { type: "logsCleared", tab: id, kind: "console" },
      { type: "logsCleared", tab: id, kind: "network" },
    ]);
    expect(after.map((e) => e.type)).toEqual(["logsCleared", "logsCleared", "network"]);
    expect((after[2] as { entry: { requestId: string } }).entry.requestId).toBe("L2");
    await h.service.stop();
  });

  test("with preserve a navigation clears nothing; a clear still tells; both flags give one message", async () => {
    const { h, id, emit, logs, told } = await opened();
    logs.console.preserve = true;
    logs.network.preserve = true;
    expect(told()).toEqual([{ type: "preserve", tab: id, on: true }]);
    emit("Page.frameNavigated", { frame: { loaderId: "L2" } });
    expect(told()).toHaveLength(1);
    logs.network.clear();
    expect(told().at(-1)).toEqual({ type: "logsCleared", tab: id, kind: "network" });
    logs.console.preserve = false;
    logs.network.preserve = false;
    expect(told().slice(2)).toEqual([{ type: "preserve", tab: id, on: false }]);
    await h.service.stop();
  });
});

describe("downloads", () => {
  test("a completed download moves to its suggested name, a clash gets (1), a cancel removes the partial", async () => {
    const h = harness();
    await h.service.ready();
    mkdirSync(h.downloads, { recursive: true });
    const f = h.fakes[0]!;
    writeFileSync(join(h.downloads, "g1"), "x");
    writeFileSync(join(h.downloads, "report.txt"), "old");
    f.client.emit("Browser.downloadWillBegin", { guid: "g1", url: "u", suggestedFilename: "report.txt" });
    f.client.emit("Browser.downloadProgress", { guid: "g1", state: "completed" });
    await new Promise((r) => setTimeout(r, 30));
    const done = h.events.find((e) => e.type === "download");
    expect(done).toEqual({ type: "download", path: join(h.downloads, "report (1).txt"), state: "done" });
    expect(existsSync(join(h.downloads, "g1"))).toBe(false);
    expect(h.events.some((e) => e.type === "notice" && e.text === "Downloading report.txt")).toBe(true);
    writeFileSync(join(h.downloads, "g2"), "x");
    f.client.emit("Browser.downloadWillBegin", { guid: "g2", url: "u", suggestedFilename: "a.bin" });
    f.client.emit("Browser.downloadProgress", { guid: "g2", state: "canceled" });
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(join(h.downloads, "g2"))).toBe(false);
    expect(h.events.some((e) => e.type === "download" && e.state === "failed")).toBe(true);
    await h.service.stop();
  });
});
