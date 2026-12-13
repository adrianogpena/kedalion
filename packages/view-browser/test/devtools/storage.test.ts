import { describe, expect, test } from "bun:test";
import type { BrowserRoutes } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../ui/src/core/rpc";
import { provide } from "../../../ui/src/core/services";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { mountStorage } from "../../src/devtools/panes/storage";
import type { LogBook } from "../../src/devtools/types";
import { fakeCtx, tick, type FakeCtxOverrides } from "../state/fakes";

useDom();

const tab = (id: string): BrowserTabInfo => ({
  id,
  targetId: id,
  url: "https://app.test/",
  title: id,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  owner: "",
  openedBy: "user",
  openedAt: 0,
  lastUsedAt: 0,
  pinned: null,
});

const snapshot: BrowserRoutes["storage.list"]["reply"] = {
  origin: "https://app.test",
  local: [{ key: "token", value: "abc" }, { key: "theme", value: "dark" }],
  session: [{ key: "step", value: "2" }],
  indexedDb: ["cache-db"],
};

async function mount(replies: FakeCtxOverrides["replies"] = { "storage.list": snapshot }) {
  const f = fakeCtx({ replies });
  f.push({ type: "tabs", tabs: [tab("t1")], active: "t1" });
  const el = document.createElement("div");
  document.body.replaceChildren(el);
  const visible = signal(false);
  const dispose = mountStorage(el, { browser: f.ctx, logs: {} as LogBook, frontend: signal(false), show() {} }, visible);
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
  const pick = (v: string) => {
    const s = q<HTMLSelectElement>("select[data-kind]");
    s.value = v;
    s.dispatchEvent(new Event("change"));
  };
  const keys = () => [...el.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent);
  const sent = (route: string) => f.calls.filter((c) => c.name === route).map((c) => c.input);
  return { ...f, el, dispose, q, click, type, pick, keys, sent };
}

describe("storage pane", () => {
  test("lists each part and filters; IndexedDB has names only", async () => {
    const p = await mount();
    expect(p.keys()).toEqual(["token", "theme"]);
    p.type('input[type="search"]', "tok");
    expect(p.keys()).toEqual(["token"]);
    p.type('input[type="search"]', "");
    p.pick("session");
    expect(p.keys()).toEqual(["step"]);
    p.pick("indexeddb");
    expect(p.keys()).toEqual(["cache-db"]);
    expect(p.q<HTMLButtonElement>('[data-a="add"]').disabled).toBe(true);
    await p.click("tbody tr");
    expect(p.el.querySelector('[data-f="value"]')).toBeNull();
    p.dispose();
  });

  test("adds, edits, deletes and clears", async () => {
    const p = await mount();
    await p.click('[data-a="add"]');
    expect(p.q<HTMLButtonElement>('[data-a="save"]').disabled).toBe(true);
    p.type('[data-f="key"]', "new");
    p.type('[data-f="value"]', "1");
    await p.click('[data-a="save"]');
    await p.click("tbody tr");
    p.type('[data-f="value"]', "xyz");
    await p.click('[data-a="save"]');
    expect(p.sent("storage.set")).toEqual([
      { tab: "t1", kind: "local", key: "new", value: "1" },
      { tab: "t1", kind: "local", key: "token", value: "xyz" },
    ]);
    expect(p.notices).toEqual(["Item saved", "Item saved"]);
    await p.click('tbody [data-act="trash"]');
    expect(p.sent("storage.remove")).toEqual([{ tab: "t1", kind: "local", key: "token" }]);
    expect(p.el.querySelector('[data-f="value"]')).toBeNull();
    await p.click('[data-a="clear"]');
    expect(p.sent("storage.clear")).toEqual([{ tab: "t1", kind: "local" }]);
    p.dispose();
  });

  test("clear site data asks and passes include cache", async () => {
    let ok = false;
    const messages: string[] = [];
    provide("ask", { confirm: async (o) => (messages.push(o.message), { ok }), file: async () => undefined });
    const p = await mount();
    await p.click('[data-a="site"]');
    expect(p.sent("storage.clearOrigin")).toEqual([]);
    ok = true;
    p.q<HTMLInputElement>("[data-cache]").checked = true;
    await p.click('[data-a="site"]');
    expect(messages.at(-1)).toContain("https://app.test, and the HTTP cache");
    expect(p.sent("storage.clearOrigin")).toEqual([{ tab: "t1", includeCache: true }]);
    expect(p.notices).toEqual(["Site data cleared."]);
    p.dispose();
  });

  test("a page without web storage is the empty text, not an error", async () => {
    const p = await mount({
      "storage.list": () => {
        throw new RpcError(400, "invalid", "noWebStorage", "This page has no web storage.");
      },
    });
    expect(p.el.textContent).toContain("This page has no web storage.");
    expect(p.notices).toEqual([]);
    expect(p.errors).toEqual([]);
    expect(p.q<HTMLButtonElement>('[data-a="site"]').disabled).toBe(true);
    p.dispose();
  });
});
