import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { config } from "../../src/core/config";
import { commands, registerView } from "../../src/core/registry";
import { go, route } from "../../src/core/router";
import { provide } from "../../src/core/services";
import { connect, connection, disconnect, pageId } from "../../src/core/socket";
import { BUSY_AFTER_MS, mountShell, resolveTarget, routableUrl, titleText, viewOfSource, viewTitle } from "../../src/shell";
import { useDom } from "../dom";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor, type Call } from "../core/fakes";

useDom();

let root: HTMLElement;
let stop: (() => void) | undefined;
let calls: Call[];
let sock: FakeWebSocket;
let mounted: string[];
let unmounted: string[];
let offViews: (() => void)[];
let notices: string[];
let bars: Record<string, string | undefined>;

beforeAll(() => stubBrowser("http://127.0.0.1:27610/"));

const addView = (id: string, title = id, withTop = false): void => {
  offViews.push(
    registerView({
      id,
      title,
      icon: "folder",
      mount(el) {
        mounted.push(id);
        el.innerHTML = withTop ? `<div class="nc-top"><div class="nc-top-end"></div></div><a id="ext" href="https://example.com/x">x</a>` : `<p>${id}</p>`;
        return () => unmounted.push(id);
      },
    }),
  );
};

const topic = (name: string, data: unknown): void => sock.message({ topic: name, data });
const popCalls = () => calls.filter((c) => c.path === "/api/window.popOut");
const link = (): HTMLAnchorElement => root.querySelector("#ext") as HTMLAnchorElement;

async function start(opts?: { popout?: string }): Promise<void> {
  stop = mountShell(root, opts);
  connect();
  await waitFor(() => FakeWebSocket.instances.length > 0);
  sock = FakeWebSocket.instances[0]!;
  sock.open();
}

beforeEach(() => {
  installFakeWebSocket();
  const f = fakeFetch((c) => {
    if (c.path === "/api/socket.ticket") return json(200, { ticket: "t" });
    if (c.path === "/api/config.schema") return json(200, { groups: [] });
    if (c.path === "/api/config.get") return json(200, { config: config.get() });
    return json(200, { ok: true, supported: true });
  });
  calls = f.calls;
  mounted = [];
  unmounted = [];
  offViews = [];
  notices = [];
  bars = {};
  provide("notify", { toast() {}, notice: (t) => void notices.push(t), errorBar: (k, t) => void (bars[k] = t) });
  config.set({});
  root = document.createElement("div");
  document.body.appendChild(root);
  connection.set("connecting");
  go("a");
});

afterEach(() => {
  stop?.();
  stop = undefined;
  for (const off of offViews) off();
  disconnect();
  root.remove();
  restoreFetch();
  restoreWebSocket();
});

describe("views", () => {
  test("route switch mounts the new view and unmounts the old one", async () => {
    addView("a");
    addView("b");
    await start();
    expect(root.querySelector(".sh-view")!.textContent).toBe("a");
    go("b");
    expect(root.querySelector(".sh-view")!.textContent).toBe("b");
    expect(mounted).toEqual(["a", "b"]);
    expect(unmounted).toEqual(["a"]);
    expect(root.querySelector('a[data-view="b"]')!.getAttribute("aria-current")).toBe("page");
    expect(root.querySelector(".sh-view")!.getAttribute("data-link-scope")).toBe("view:b");
  });

  test("an unknown id falls back to the start view and the hash follows", async () => {
    addView("a");
    addView("b");
    await start();
    go("nope");
    expect(route.get().view).toBe("a");
    expect(root.querySelector(".sh-view")!.textContent).toBe("a");
  });

  test("settings keeps the shown view", async () => {
    addView("a");
    addView("b");
    await start();
    go("b");
    go("settings");
    expect(root.querySelector(".sh-view")!.textContent).toBe("b");
    expect(mounted).toEqual(["a", "b"]);
  });

  test("rail has one item per view, no Settings entry, labels from the title", async () => {
    addView("a", "Alpha");
    addView("b", "Beta");
    await start();
    const items = [...root.querySelectorAll(".nc-rail a")];
    expect(items.map((a) => a.querySelector(".nc-rail-label")!.textContent)).toEqual(["Alpha", "Beta"]);
    expect(root.querySelector(".nc-rail [data-badge], .nc-rail .nc-dot")).toBeNull();
  });

  test("nav commands are registered per view", async () => {
    addView("a", "Alpha");
    await start();
    const c = commands.get().find((x) => x.id === "nav.a")!;
    expect(c.keys).toEqual(["Ctrl+1"]);
    stop?.();
    stop = undefined;
    expect(commands.get().some((x) => x.id === "nav.a")).toBe(false);
  });
});

describe("pop-outs", () => {
  test("a popped-out view is marked, leaves the main window and a click focuses it", async () => {
    addView("a");
    addView("b");
    await start();
    topic("windows", [{ id: "w1", view: "a" }]);
    const item = root.querySelector('a[data-view="a"]') as HTMLAnchorElement;
    expect(item.classList.contains("popped")).toBe(true);
    expect(item.querySelector(".popped-mark")).not.toBeNull();
    expect(item.title).toBe("a - Open in its own window");
    expect(route.get().view).toBe("b");
    item.click();
    await waitFor(() => popCalls().length === 1);
    expect(popCalls()[0]!.body).toEqual({ view: "a", title: "a" });
    expect(route.get().view).toBe("b");
    topic("windows", []);
    expect(root.querySelector(".popped")).toBeNull();
    expect(route.get().view).toBe("b");
  });

  test("the pop-out button asks the server; the last view cannot pop out", async () => {
    addView("a", "a", true);
    addView("b");
    await start();
    (root.querySelector('[data-sh="popout"]') as HTMLButtonElement).click();
    await waitFor(() => popCalls().length === 1);
    topic("windows", [{ id: "w1", view: "b" }]);
    (root.querySelector('[data-sh="popout"]') as HTMLButtonElement).click();
    expect(notices).toEqual(["One view stays in the main window."]);
    expect(popCalls().length).toBe(1);
  });

  test("pop-out mode has no rail and shows only its view", async () => {
    addView("a");
    addView("b");
    go("b");
    await start({ popout: "b" });
    expect(root.querySelector(".nc-rail")).toBeNull();
    expect(root.querySelector(".nc-shell")!.hasAttribute("data-popout")).toBe(true);
    expect(root.querySelector(".sh-view")!.textContent).toBe("b");
    expect(document.title).toBe("b");
  });

  test("the gear opens settings on the view's page", async () => {
    addView("stopped", "Stopped", true);
    await start();
    go("stopped");
    (root.querySelector('[data-sh="gear"]') as HTMLButtonElement).click();
    expect(route.get().view).toBe("settings");
    expect(route.get().params.get("page")).toBe("agents");
  });
});

describe("navigate topic", () => {
  test("acts only for its own page id", async () => {
    addView("a");
    addView("explorer");
    await start();
    topic("navigate", { window: "other", verb: "view", value: "explorer" });
    expect(route.get().view).toBe("a");
    topic("navigate", { window: pageId, verb: "explorer", value: "/x" });
    expect(route.get().view).toBe("explorer");
    expect(route.get().params.get("path")).toBe("/x");
  });
});

describe("title and busy", () => {
  test("title helper and badge from the status topic", async () => {
    expect(titleText("Agents", undefined, 0, false)).toBe("Agents · Kedalion");
    expect(titleText("Agents", undefined, 3, false)).toBe("(3) Agents · Kedalion");
    expect(titleText("Agents", "Run 4", 2, false)).toBe("(2) Run 4 — Kedalion");
    expect(titleText("Agents", "Run 4", 2, true)).toBe("Run 4");
    expect(viewOfSource("agents.indexer")).toBe("agents");
    addView("a", "Alpha");
    await start();
    expect(document.title).toBe("Alpha · Kedalion");
    topic("status", { badges: { agents: 2, x: 1 } });
    expect(document.title).toBe("(3) Alpha · Kedalion");
    viewTitle.set("Detail");
    expect(document.title).toBe("(3) Detail — Kedalion");
    config.set({ agents: { doNotDisturb: true } });
    expect(document.title).toBe("Detail — Kedalion");
  });

  test("a source is busy only after 1200 ms", async () => {
    addView("a");
    await start();
    const item = () => root.querySelector('a[data-view="a"]')!;
    topic("status", { busy: { a: true } });
    expect(item().hasAttribute("aria-busy")).toBe(false);
    await new Promise((r) => setTimeout(r, BUSY_AFTER_MS + 100));
    expect(item().getAttribute("aria-busy")).toBe("true");
    topic("status", { busy: { a: false } });
    expect(item().hasAttribute("aria-busy")).toBe(false);
    topic("status", { busy: { a: true } });
    topic("status", { busy: { a: false } });
    await new Promise((r) => setTimeout(r, BUSY_AFTER_MS + 100));
    expect(item().hasAttribute("aria-busy")).toBe(false);
  });
});

describe("connection", () => {
  test("lost shows the bar, open clears it", async () => {
    addView("a");
    await start();
    connection.set("lost");
    expect(bars.connection).toBe("The app server is not responding.");
    connection.set("open");
    expect(bars.connection).toBeUndefined();
    expect(root.querySelector<HTMLElement>(".sh-end")!.hidden).toBe(true);
  });

  test("ended and stopped show their screens", async () => {
    addView("a");
    await start();
    connection.set("ended");
    expect(bars.connection).toBe("This session has ended. Open Kedalion again.");
    expect(root.querySelector<HTMLElement>(".sh-end")!.hidden).toBe(false);
    expect(root.querySelector(".sh-end-text")!.textContent).toBe("This session has ended. Open Kedalion again.");
    connection.set("stopped");
    expect(root.querySelector(".sh-end-text")!.textContent).toBe("Kedalion has stopped.");
    expect(bars.connection).toBeUndefined();
  });
});

describe("appearance", () => {
  test("config changes apply live to <html>", async () => {
    addView("a");
    await start();
    config.set({ appearance: { depth: "paper", density: "compact", nightShift: true, reduceMotion: "on", menuLabels: true } });
    const h = document.documentElement;
    expect(h.getAttribute("data-theme")).toBe("paper");
    expect(h.getAttribute("data-density")).toBe("compact");
    expect(h.hasAttribute("data-nightshift")).toBe(true);
    expect(h.getAttribute("data-motion")).toBe("reduce");
    expect(h.hasAttribute("data-rail")).toBe(false);
    config.set({ appearance: { depth: "ink" } });
    expect(h.getAttribute("data-theme")).toBe("ink");
    expect(h.hasAttribute("data-density")).toBe(false);
    expect(h.getAttribute("data-rail")).toBe("mini");
  });
});

describe("links", () => {
  test("routableUrl ignores same-origin, file, mailto and empty", () => {
    expect(routableUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(routableUrl("http://127.0.0.1:27610/x")).toBeUndefined();
    expect(routableUrl("/relative")).toBeUndefined();
    expect(routableUrl("file:///c:/x.txt")).toBeUndefined();
    expect(routableUrl("mailto:a@b.c")).toBeUndefined();
    expect(routableUrl("kedalion://view?id=agents")).toBeUndefined();
    expect(routableUrl(null)).toBeUndefined();
  });

  test("the innermost scope wins, else links.openIn", async () => {
    addView("a", "a", true);
    await start();
    config.set({ links: { openIn: "external", scopes: { "view:a": "internal", "panel:p": "external" } } });
    const a = link();
    expect(resolveTarget(a)).toBe("internal");
    const panel = document.createElement("div");
    panel.setAttribute("data-link-scope", "panel:p");
    a.replaceWith(panel);
    panel.append(a);
    expect(resolveTarget(a)).toBe("external");
    config.set({ links: { openIn: "external", scopes: {} } });
    expect(resolveTarget(a)).toBe("external");
    config.set({ links: { scopes: {} } });
    expect(resolveTarget(a)).toBe("internal");
  });

  test("an internal link opens the Browser view", async () => {
    addView("a", "a", true);
    addView("browser");
    await start();
    config.set({ links: { openIn: "internal", scopes: {} } });
    const ev = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(route.get().view).toBe("browser");
    expect(route.get().params.get("url")).toBe("https://example.com/x");
  });

  test("an internal link with the Browser popped out opens the tab there, then focuses it", async () => {
    addView("a", "a", true);
    addView("browser");
    await start();
    topic("windows", [{ id: "w1", view: "browser" }]);
    config.set({ links: { openIn: "internal", scopes: {} } });
    const ev = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => popCalls().length === 1);
    const paths = calls.map((c) => c.path);
    expect(paths.indexOf("/api/browser.tabs.open")).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf("/api/browser.tabs.open")).toBeLessThan(paths.indexOf("/api/window.popOut"));
    expect(calls.find((c) => c.path === "/api/browser.tabs.open")!.body).toEqual({ url: "https://example.com/x" });
    expect(popCalls()[0]!.body).toEqual({ view: "browser", title: "browser" });
    expect(route.get().view).toBe("a");
  });

  test("an external link goes to link.openExternal, also on middle click", async () => {
    addView("a", "a", true);
    await start();
    config.set({ links: { openIn: "external", scopes: {} } });
    const ev = new window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    link().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => calls.some((c) => c.path === "/api/link.openExternal"));
    expect(calls.find((c) => c.path === "/api/link.openExternal")!.body).toEqual({ url: "https://example.com/x" });
  });

  test("file and same-origin links are left alone", async () => {
    addView("a", "a", true);
    await start();
    config.set({ links: { openIn: "external", scopes: {} } });
    for (const href of ["file:///c:/x.txt", "http://127.0.0.1:27610/y", "mailto:a@b.c"]) {
      link().setAttribute("href", href);
      const ev = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      link().dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(calls.some((c) => c.path === "/api/link.openExternal")).toBe(false);
  });

  test("window.open with an external URL is routed and returns null", async () => {
    addView("a", "a", true);
    await start();
    config.set({ links: { openIn: "external", scopes: {} } });
    expect(window.open("https://example.com/w")).toBeNull();
    await waitFor(() => calls.some((c) => c.path === "/api/link.openExternal"));
  });
});
