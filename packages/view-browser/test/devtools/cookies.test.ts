import { describe, expect, test } from "bun:test";
import type { BrowserCookie } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../ui/src/core/rpc";
import { provide } from "../../../ui/src/core/services";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { mountCookies, parseExpires } from "../../src/devtools/panes/cookies";
import type { LogBook } from "../../src/devtools/types";
import { fakeCtx, tick, type FakeCtxOverrides } from "../state/fakes";

useDom();

const tab = (id: string, extra: Partial<BrowserTabInfo> = {}): BrowserTabInfo => ({
  id,
  targetId: id,
  url: "https://app.test/home",
  title: id,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "",
  openedBy: "user",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
  ...extra,
});

const cookie = (name: string, extra: Partial<BrowserCookie> = {}): BrowserCookie => ({ name, value: `${name}-value`, domain: "app.test", path: "/", size: 1, httpOnly: false, secure: false, ...extra });

async function mount(replies: FakeCtxOverrides["replies"], tabs = [tab("t1")]) {
  const f = fakeCtx({ replies });
  f.push({ type: "tabs", tabs, active: tabs[0]?.id });
  const el = document.createElement("div");
  document.body.replaceChildren(el);
  const visible = signal(false);
  const dispose = mountCookies(el, { browser: f.ctx, logs: {} as LogBook, frontend: signal(false), show() {} }, visible);
  visible.set(true);
  await tick();
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const click = async (s: string) => {
    q(s).click();
    await tick();
    await tick();
  };
  const type = (s: string, v: string) => {
    const i = q<HTMLInputElement>(s);
    i.value = v;
    i.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const names = () => [...el.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
  const sent = (route: string) => f.calls.filter((c) => c.name === route).map((c) => c.input);
  return { ...f, el, visible, dispose, q, click, type, names, sent };
}

describe("cookies pane", () => {
  test("lists, shows expiry and flags, filters and changes the scope", async () => {
    const p = await mount({ "cookies.list": { cookies: [cookie("sid", { httpOnly: true, sameSite: "Lax" }), cookie("theme", { expires: 1893456000 })] } });
    expect(p.names()).toEqual(["sid", "theme"]);
    expect(p.el.textContent).toContain("Session");
    expect(p.el.textContent).toContain("2030-01-01 00:00:00");
    expect(p.el.textContent).toContain("HttpOnly SameSite=Lax");
    p.type('input[type="search"]', "the");
    expect(p.names()).toEqual(["theme"]);
    const scope = p.q<HTMLSelectElement>("select[data-scope]");
    scope.value = "all";
    scope.dispatchEvent(new Event("change"));
    await tick();
    expect(p.sent("cookies.list").at(-1)).toEqual({ tab: "t1", scope: "all" });
    p.dispose();
  });

  test("adds a cookie", async () => {
    const p = await mount({ "cookies.list": { cookies: [] } });
    expect(p.el.textContent).toContain("No cookies.");
    await p.click('[data-a="add"]');
    expect(p.q<HTMLInputElement>('[data-f="domain"]').value).toBe("app.test");
    expect(p.q<HTMLButtonElement>('[data-a="save"]').disabled).toBe(true);
    p.type('[data-f="name"]', "a");
    p.type('[data-f="value"]', "1");
    p.type('[data-f="expires"]', "2030-01-01 00:00:00");
    await p.click('[data-a="save"]');
    expect(p.sent("cookies.set")).toEqual([{ tab: "t1", cookie: { name: "a", value: "1", domain: "app.test", path: "/", expires: 1893456000, httpOnly: false, secure: false } }]);
    expect(p.sent("cookies.delete")).toEqual([]);
    expect(p.notices).toEqual(["Cookie added"]);
    p.dispose();
  });

  test("an edit with a new name deletes the old cookie first; a reload keeps the typed text", async () => {
    const p = await mount({ "cookies.list": { cookies: [cookie("sid")] } });
    await p.click("tbody tr");
    p.type('[data-f="name"]', "sid2");
    p.push({ type: "tabs", tabs: [tab("t1", { url: "https://app.test/next" })], active: "t1" });
    await tick();
    expect(p.sent("cookies.list")).toHaveLength(2);
    expect(p.q<HTMLInputElement>('[data-f="name"]').value).toBe("sid2");
    await p.click('[data-a="save"]');
    const order = p.calls.filter((c) => c.name === "cookies.delete" || c.name === "cookies.set").map((c) => c.name);
    expect(order).toEqual(["cookies.delete", "cookies.set"]);
    expect(p.sent("cookies.delete")).toEqual([{ tab: "t1", name: "sid", domain: "app.test", path: "/" }]);
    expect(p.notices).toEqual(["Cookie saved"]);
    p.dispose();
  });

  test("an invalid expiry is marked and nothing is sent", async () => {
    const p = await mount({ "cookies.list": { cookies: [cookie("sid")] } });
    await p.click("tbody tr");
    p.type('[data-f="expires"]', "tomorrow");
    await p.click('[data-a="save"]');
    expect(p.q('[data-f="expires"]').getAttribute("aria-invalid")).toBe("true");
    expect(p.sent("cookies.set")).toEqual([]);
    expect(parseExpires("")).toBeUndefined();
    expect(parseExpires("2030-01-01T00:00:00Z")).toBe(1893456000);
    p.dispose();
  });

  test("deletes at once and copies the value", async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
    const p = await mount({ "cookies.list": { cookies: [cookie("sid")] } });
    await p.click('tbody [data-act="copy"]');
    expect(copied).toEqual(["sid-value"]);
    expect(p.notices).toEqual(["Copied"]);
    await p.click('tbody [data-act="trash"]');
    expect(p.sent("cookies.delete")).toEqual([{ tab: "t1", name: "sid", domain: "app.test", path: "/" }]);
    expect(p.sent("cookies.list")).toHaveLength(2);
    p.dispose();
  });

  test("clear page runs at once; clear all asks", async () => {
    let ok = false;
    let asked = 0;
    provide("ask", { confirm: async () => (asked++, { ok }), file: async () => undefined });
    const p = await mount({ "cookies.list": { cookies: [cookie("sid")] } });
    await p.click('[data-a="clearpage"]');
    expect(asked).toBe(0);
    await p.click('[data-a="clearall"]');
    expect(asked).toBe(1);
    expect(p.sent("cookies.clear")).toEqual([{ tab: "t1", scope: "page" }]);
    ok = true;
    await p.click('[data-a="clearall"]');
    expect(p.sent("cookies.clear").at(-1)).toEqual({ tab: "t1", scope: "all" });
    p.dispose();
  });

  test("a refusal is a notice and a late answer of another tab is dropped", async () => {
    let release = (_: { cookies: BrowserCookie[] }) => {};
    const p = await mount(
      {
        "cookies.list": (input) => (input.tab === "t1" ? new Promise((r) => (release = r)) : { cookies: [cookie("second")] }),
        "cookies.delete": () => {
          throw new RpcError(400, "invalid", "bad", "No such cookie.");
        },
      },
      [tab("t1"), tab("t2")],
    );
    p.push({ type: "tabs", tabs: [tab("t1"), tab("t2")], active: "t2" });
    await tick();
    release({ cookies: [cookie("first")] });
    await tick();
    expect(p.names()).toEqual(["second"]);
    await p.click('tbody [data-act="trash"]');
    expect(p.notices).toEqual(["No such cookie."]);
    p.dispose();
  });
});
