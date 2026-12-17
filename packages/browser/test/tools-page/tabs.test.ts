import { afterEach, describe, expect, test } from "bun:test";
import { setBrowserService } from "../../src/holder";
import { ageText, createTabTools, pageSession, resolveTab } from "../../src/ext/g8";
import { ctxOf, deps, fakeService, fakeSession, NOW, rec } from "./fake";

afterEach(() => setBrowserService(undefined));

const run = (name: string, caller: string | null, args: Record<string, unknown>, d = deps()) => {
  const t = createTabTools(d).find((x) => x.name === name)!;
  return t.handler(ctxOf(caller), args) as Promise<string>;
};

const readySession = (extra: Record<string, unknown> = {}) =>
  fakeSession((method, p) => {
    if (method !== "Runtime.evaluate") return {};
    const e = String(p.expression);
    if (e.includes("document.readyState")) return { result: { value: "complete" } };
    return { result: { value: JSON.stringify({ title: "Page", url: "https://example.test/x", challenge: null, ...extra }) } };
  });

describe("resolveTab and pageSession", () => {
  test("a dialog blocks, sends the waiting notification and skipGuard passes", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" })], dialogOn: "t1" });
    await expect(resolveTab(ctxOf("L1"), undefined, "read")).rejects.toMatchObject({ code: "dialog_open" });
    expect(f.notified).toEqual([{ tab: "t1", reason: "dialog" }]);
    expect((await resolveTab(ctxOf("L1"), "t1", "read", { skipGuard: true })).id).toBe("t1");
  });

  test("errors of the service pass through", async () => {
    fakeService({ tabs: [rec({ id: "t1" })] });
    await expect(resolveTab(ctxOf("L9"), undefined, "read")).rejects.toMatchObject({ code: "no_tab" });
    await expect(resolveTab(ctxOf("L1"), "t7", "read")).rejects.toMatchObject({ code: "unknown_tab" });
    await expect(resolveTab(ctxOf(null), undefined, "act")).rejects.toMatchObject({ code: "invalid_args" });
  });

  test("frame resolves through the frame list", async () => {
    fakeService({
      tabs: [rec({ id: "t1" })],
      frames: [
        { id: "f1", url: "https://alpha.example.test/a/page" },
        { id: "f2", url: "https://beta.example.test/b/page" },
      ],
    });
    const s = await pageSession(ctxOf("L1"), undefined, "read", { frame: "beta" });
    expect(s.frameId).toBe("f2");
    expect((await pageSession(ctxOf("L1"), undefined, "read", { frame: "1" })).frameId).toBe("f1");
    await expect(pageSession(ctxOf("L1"), undefined, "read", { frame: "gamma" })).rejects.toThrow(/Cross-origin iframes of tab t1:\n1\. alpha/);
    expect((await pageSession(ctxOf("L1"), undefined, "read")).frameId).toBeUndefined();
  });
});

describe("browser_tabs", () => {
  test("age format", () => {
    expect([ageText(0), ageText(59_999), ageText(60_000), ageText(3_599_000), ageText(3_600_000), ageText(86_399_000), ageText(86_400_000), ageText(3 * 86_400_000)]).toEqual(["0s", "59s", "1m", "59m", "1h", "23h", "1d", "3d"]);
  });

  test("line format with owners, pins, loading and frames", async () => {
    fakeService({
      tabs: [
        rec({ id: "t1", title: "Home", url: "https://a.test/", owner: "L1", pinned: "L1", openedAt: NOW - 125_000, lastUsedAt: NOW - 4_000 }),
        rec({ id: "t2", title: "", url: "https://b.test/", owner: "user", openedBy: "user", loading: true }),
        rec({ id: "t3", title: "C", url: "https://c.test/", owner: "DEAD", openedAt: NOW - 7_200_000 }),
        rec({ id: "t4", title: "D", url: "https://d.test/", owner: "anonymous" }),
      ],
      active: "t1",
      frames: [{ id: "f", url: "https://inner.example.test/p/page" }],
    });
    const out = await run("browser_tabs", "L1", { frames: true });
    const lines = out.split("\n");
    expect(lines[0]).toBe("* t1 [pinned]  Home  https://a.test/  (Session L1, mcp, opened 2m, used 4s)");
    expect(lines).toContain("    frame 1: inner…/page");
    expect(out).toContain("  t2  (untitled)  https://b.test/  (loading)  (user, user, opened 10s, used 5s)");
    expect(out).toContain("  (ended: Session DEAD, mcp, opened 2h, used 5s)");
    expect(out).toContain("  (anonymous, mcp,");
  });

  test("no tabs and the tab filter", async () => {
    fakeService({ tabs: [] });
    expect(await run("browser_tabs", "L1", {})).toBe("No tabs are open.");
    fakeService({ tabs: [rec({ id: "t1" }), rec({ id: "t2", url: "https://o.test/" })] });
    const out = await run("browser_tabs", "L1", { tab: "t2" });
    expect(out.split("\n").length).toBe(1);
    expect(out).toContain("t2");
  });

  test("pin and unpin pass the force flag", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" })] });
    await run("browser_tabs", "L1", { pin: "t1", force: true });
    await run("browser_tabs", "L1", { unpin: "t1" });
    expect(f.pins).toEqual([
      { id: "t1", on: true, force: true },
      { id: "t1", on: false, force: false },
    ]);
  });

  test("closeStale closes blank, duplicate and ended tabs with reasons, spares active, pinned and live others", async () => {
    const f = fakeService({
      tabs: [
        rec({ id: "t1", url: "https://a.test/" }),
        rec({ id: "t2", url: "about:blank" }),
        rec({ id: "t3", url: "https://a.test/" }),
        rec({ id: "t4", url: "https://z.test/", owner: "DEAD" }),
        rec({ id: "t5", url: "about:blank", pinned: "L1" }),
        rec({ id: "t6", url: "about:blank", owner: "L2" }),
        rec({ id: "t7", url: "https://boot.test/", title: "Contacting Miles..." }),
        rec({ id: "t8", url: "https://b.test/" }),
      ],
      active: "t1",
    });
    const out = await run("browser_tabs", "L1", { closeStale: true });
    expect(out.split("\n")[0]).toBe("Closed 3 stale tabs: t2 (blank), t3 (duplicate of t1), t4 (ended session)");
    expect(f.closed).toEqual(["t2", "t3", "t4"]);
    expect(out).toContain('[stale: title still "Contacting Miles...", page may be stuck loading the app]');
    expect(out.split("\n").slice(1).join("\n")).not.toContain(" t3 ");
  });
});

describe("browser_close", () => {
  test("default tab, tab and all", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" }), rec({ id: "t2" }), rec({ id: "t3", owner: "user" })] });
    expect(await run("browser_close", "L1", {})).toBe("Closed 1 tab: t2");
    expect(f.closed).toEqual(["t2"]);
    expect(await run("browser_close", "L1", { all: true })).toBe("Closed 1 tab: t1");
  });

  test("all closes only own tabs and reports none left", async () => {
    fakeService({ tabs: [rec({ id: "t1", owner: "user" })] });
    expect(await run("browser_close", "L1", { all: true })).toBe("No tabs to close.");
  });

  test("tab with all is invalid, anonymous all needs a tab", async () => {
    fakeService({ tabs: [rec({ id: "t1" })] });
    await expect(run("browser_close", "L1", { tab: "t1", all: true })).rejects.toMatchObject({ code: "invalid_args", message: "pass tab or all, not both" });
    await expect(run("browser_close", null, { all: true })).rejects.toMatchObject({ code: "invalid_args" });
  });

  test("another owner needs force, a pinned tab needs force", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1", owner: "user" }), rec({ id: "t2", pinned: "L1" })] });
    await expect(run("browser_close", "L1", { tab: "t1" })).rejects.toMatchObject({ code: "not_owner" });
    expect(await run("browser_close", "L1", { tab: "t1", force: true })).toBe("Closed 1 tab: t1");
    await expect(run("browser_close", "L1", { tab: "t2" })).rejects.toMatchObject({
      code: "invalid_args",
      message: "tab t2 is pinned; unpin it first with browser_tabs unpin=t2",
    });
    expect(await run("browser_close", "L1", { tab: "t2", force: true })).toBe("Closed 1 tab: t2");
    expect(f.closed).toEqual(["t1", "t2"]);
  });

  test("unknown tab", async () => {
    fakeService({ tabs: [] });
    await expect(run("browser_close", "L1", { tab: "t9" })).rejects.toMatchObject({ code: "unknown_tab" });
  });
});

describe("browser_open and browser_navigate", () => {
  test("new tab with the load report", async () => {
    const f = fakeService({ tabs: [], session: readySession(), network: [{ id: 1, method: "GET", url: "https://example.test/x", type: "document", status: 200, done: true }] });
    const out = await run("browser_open", "L1", { url: "example.test/x" });
    expect(out).toBe("Opened in tab t1\nURL: https://example.test/x\nTitle: Page\nStatus: 200");
    expect(f.opened).toEqual([{ caller: "L1", url: "https://example.test/x", newTab: false }]);
  });

  test("own tab is reused and reported as loaded", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: readySession(), network: [{ id: 1, method: "GET", url: "u", type: "document", status: 304, done: true }] });
    const out = await run("browser_open", "L1", { url: "https://example.test/x" });
    expect(out.startsWith("Loaded in tab t1\n")).toBe(true);
    expect(out).toContain("Status: 304");
  });

  test("limit reuse is named, anonymous callers always open a new tab", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" }), rec({ id: "t2", owner: "user" })], max: 2, session: readySession() });
    const out = await run("browser_open", "L1", { url: "https://example.test/x", newTab: true });
    expect(out.split("\n")[0]).toBe("Opened in tab t1 (tab limit reached: reused t1)");
    await run("browser_open", null, { url: "https://example.test/y", wait: false });
    expect(f.opened.at(-1)).toEqual({ caller: null, url: "https://example.test/y", newTab: true });
  });

  test("wait=false", async () => {
    fakeService({ tabs: [], session: readySession() });
    expect(await run("browser_open", "L1", { url: "https://example.test/x", wait: false })).toBe("Opened https://example.test/x in tab t1");
  });

  test("navigation failure of the main document", async () => {
    fakeService({ tabs: [], network: [{ id: 1, method: "GET", url: "u", type: "document", failed: "net::ERR_NAME_NOT_RESOLVED", done: true }] });
    await expect(run("browser_open", "L1", { url: "https://nope.test/" })).rejects.toMatchObject({
      code: "nav_failed",
      message: "Navigation failed: net::ERR_NAME_NOT_RESOLVED (tab t1, https://nope.test/)",
    });
  });

  test("bad addresses and files", async () => {
    fakeService({ tabs: [] });
    await expect(run("browser_open", "L1", { url: "two words" })).rejects.toMatchObject({ code: "invalid_url" });
    await expect(run("browser_open", "L1", { url: "C:\\definitely\\missing\\a.html" })).rejects.toMatchObject({ code: "not_found" });
  });

  test("goto needs a url and matches open without newTab", async () => {
    const f = fakeService({ tabs: [rec({ id: "t1" })], session: readySession() });
    await expect(run("browser_navigate", "L1", { action: "goto" })).rejects.toMatchObject({ code: "invalid_args" });
    const out = await run("browser_navigate", "L1", { action: "goto", url: "https://example.test/x" });
    expect(out.startsWith("Loaded in tab t1\n")).toBe(true);
    expect(f.opened.at(-1)?.newTab).toBe(false);
  });

  test("back, reload with report; stop without", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: readySession() });
    expect((await run("browser_navigate", "L1", { action: "reload" })).startsWith("reload done on tab t1\nURL: https://example.test/x")).toBe(true);
    expect(await run("browser_navigate", "L1", { action: "stop" })).toBe("stop done on tab t1");
  });

  test("load report notes: still loading, boot title, bot check, closed tab, file status", async () => {
    const t = rec({ id: "t1", loading: true });
    fakeService({ tabs: [t], session: readySession() });
    const still = await run("browser_open", "L1", { url: "https://example.test/x", timeoutMs: 1000 });
    expect(still).toContain("Still loading after 1s.");
    const boot = fakeService({ tabs: [rec({ id: "t1" })], session: readySession({ title: "Loading..." }) });
    expect(await run("browser_open", "L1", { url: "https://example.test/x" })).toContain('Page still loading the app: the title is "Loading..."; browser_wait_for text or eval until the app is ready, or reload if it never changes.');
    const bot = fakeService({ tabs: [rec({ id: "t1" })], session: readySession({ challenge: "Cloudflare" }) });
    expect(await run("browser_open", "L1", { url: "https://example.test/x" })).toContain("Bot check: the page shows a Cloudflare check");
    expect(bot.notified).toEqual([{ tab: "t1", reason: "bot" }]);
    expect(boot.notified).toEqual([]);
    const file = fakeService({ tabs: [rec({ id: "t1" })], session: readySession({ url: "file:///C:/a.html" }) });
    expect(await run("browser_navigate", "L1", { action: "reload" })).toContain("Status: (file)");
    expect(file.notified).toEqual([]);
  });

  test("knowledge hint is appended for web pages", async () => {
    fakeService({ tabs: [rec({ id: "t1" })], session: readySession() });
    const out = await run("browser_open", "L1", { url: "https://example.test/x" }, deps({ knowledgeHint: (_c, origin) => `Notes for ${origin}` }));
    expect(out.endsWith("\n\nNotes for https://example.test/x")).toBe(true);
  });
});
