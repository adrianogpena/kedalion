import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { schema } from "../../../ui/src/core/config";
import { settingsPages, views } from "../../../ui/src/core/registry";
import { RpcError } from "../../../ui/src/core/rpc";
import { provide } from "../../../ui/src/core/services";
import { pageOf, rowExtras, type CustomContext } from "../../../ui/src/settings/row-extras";
import { fakeFetch, json, restoreFetch } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import {
  BROWSER_KEYS,
  BROWSER_PAGE,
  INTEGRATIONS_KEYS,
  INTEGRATIONS_PAGE,
  LINKS_KEYS,
  LINKS_PAGE,
  registerBrowserSettings,
} from "../../src/settings";
import { mountClearData } from "../../src/settings/clear-data";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const SHIPPED = { "panel:tickets": "external", "view:dashboard": "external" };
const DEPS = { panelKinds: () => [{ id: "tickets", title: "Tickets" }] };

let off: (() => void) | undefined;
beforeEach(() => {
  schema.set({
    groups: [{ name: "links", fields: [{ key: "links.scopes", label: "Link scopes", default: SHIPPED, needsRestart: false, schema: { type: "object" } }] }],
  });
  views.set([
    { id: "dashboard", title: "Dashboard" },
    { id: "browser", title: "Browser" },
  ] as never);
  off = registerBrowserSettings(DEPS);
});
afterEach(() => {
  off?.();
  off = undefined;
  views.set([]);
  schema.set({ groups: [] });
});

function mount(key: string, value: unknown) {
  const saved: unknown[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const ctx: CustomContext = { key, value, get: () => undefined, save: async (v) => void saved.push(v) };
  rowExtras[key]!.custom!(host, ctx);
  return { host, saved };
}

const change = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

describe("pages", () => {
  test("registers the three pages and places every key", () => {
    const pages = settingsPages.get();
    const page = (id: string) => pages.find((p) => p.id === id)!;
    expect(page(BROWSER_PAGE).title).toBe("Browser");
    expect(typeof page(BROWSER_PAGE).mount).toBe("function");
    expect(page(LINKS_PAGE).parent).toBe("browser");
    expect(page(INTEGRATIONS_PAGE).parent).toBe("browser");
    for (const k of BROWSER_KEYS) expect(pageOf(k)).toBe("browser");
    for (const k of LINKS_KEYS) expect(pageOf(k)).toBe("browser.links");
    for (const k of INTEGRATIONS_KEYS) expect(pageOf(k)).toBe("browser.integrations");
    expect(rowExtras["browser.knowledgeSites"]!.group).toBe("Site knowledge");
  });

  test("approval marks match their own prefix", () => {
    const exe = rowExtras["browser.executable"]!.approval!;
    const ext = rowExtras["general.browser"]!.approval!;
    expect(exe({ key: "browserExecutable:/x" }, "/x")).toBe(true);
    expect(exe({ key: "externalBrowser:/x" }, "/x")).toBe(false);
    expect(ext({ key: "externalBrowser:/x" }, "/x")).toBe(true);
  });

  test("unregister removes pages and extras", () => {
    off?.();
    off = undefined;
    expect(settingsPages.get().some((p) => p.id === BROWSER_PAGE)).toBe(false);
    expect(rowExtras["links.scopes"]).toBeUndefined();
  });
});

describe("link scopes", () => {
  const line = (host: HTMLElement, scope: string) => host.querySelector<HTMLElement>(`[data-scope="${scope}"]`)!;

  test("lists views except Browser and panel kinds", () => {
    const { host } = mount("links.scopes", SHIPPED);
    expect([...host.querySelectorAll<HTMLElement>("[data-scope]")].map((e) => e.dataset.scope)).toEqual(["view:dashboard", "panel:tickets"]);
    expect(host.querySelector(".nc-badge")).toBeNull();
  });

  test("saving sends the full map and keeps unknown scopes", () => {
    const { host, saved } = mount("links.scopes", { ...SHIPPED, "panel:gone": "internal" });
    change(line(host, "view:dashboard").querySelector("select")!, "");
    expect(saved).toEqual([{ "panel:tickets": "external", "panel:gone": "internal" }]);
  });

  test("a modified line resets alone to the shipped value", () => {
    const { host, saved } = mount("links.scopes", { "panel:tickets": "internal", "panel:gone": "internal" });
    expect(line(host, "panel:tickets").textContent).toContain("modified");
    line(host, "panel:tickets").querySelector("button")!.click();
    expect(saved).toEqual([{ "panel:tickets": "external", "panel:gone": "internal" }]);
  });

  test("the row is not modified when only the key order differs", () => {
    const { modified } = rowExtras["links.scopes"]!;
    expect(modified!({ "view:dashboard": "external", "panel:tickets": "external" }, SHIPPED)).toBe(false);
    expect(modified!({ "panel:tickets": "external" }, SHIPPED)).toBe(true);
  });
});

describe("system browser", () => {
  test("a preset saves at once", () => {
    const { host, saved } = mount("general.browser", "");
    change(host.querySelector("select")!, "edge");
    expect(saved).toEqual(["edge"]);
  });

  test("custom program shows the path field and saves a typed or picked path", async () => {
    provide("ask", { confirm: async () => ({ ok: false }), file: async () => "/opt/picked" });
    const { host, saved } = mount("general.browser", "");
    change(host.querySelector("select")!, "custom");
    expect(saved).toEqual([]);
    change(host.querySelector("input")!, "  /opt/typed  ");
    host.querySelector<HTMLElement>("[data-browse]")!.click();
    await flush();
    expect(saved).toEqual(["/opt/typed", "/opt/picked"]);
  });

  test("after a refusal the stored value shows again", () => {
    const { host } = mount("general.browser", "/opt/old");
    expect(host.querySelector("select")!.value).toBe("custom");
    expect(host.querySelector("input")!.value).toBe("/opt/old");
  });

  test("a saved program that is not there shows a warning", async () => {
    fakeFetch(() => json(200, { exists: false }));
    const { host } = mount("general.browser", "/opt/gone");
    await flush();
    restoreFetch();
    expect(host.textContent).toContain("Program not found; the system default is used.");
  });

  test("its section moves below the link rows", () => {
    const set = document.createElement("fieldset");
    set.innerHTML = '<section class="nc-setrows" id="sys"><div></div></section><section class="nc-setrows" id="links"></section>';
    const ctx: CustomContext = { key: "general.browser", value: "", get: () => undefined, save: async () => {} };
    rowExtras["general.browser"]!.custom!(set.querySelector("#sys > div") as HTMLElement, ctx);
    expect([...set.children].map((c) => c.id)).toEqual(["links", "sys"]);
  });
});

describe("clear site data", () => {
  async function run(reply: () => Promise<{ freedBytes: number; cancelled?: boolean }>) {
    const notices: string[] = [];
    const errors: string[] = [];
    const host = document.createElement("div");
    const stop = mountClearData(host, {
      call: (async () => reply()) as never,
      notify: { notice: (t) => void notices.push(t), errorBar: (_k, t) => void (t && errors.push(t)) },
    });
    host.querySelector("button")!.click();
    await flush();
    const disabled = host.querySelector("button")!.disabled;
    stop();
    return { notices, errors, disabled };
  }

  test("ok shows the freed size", async () => {
    const r = await run(async () => ({ freedBytes: 120 * 1024 ** 2 }));
    expect(r).toEqual({ notices: ["Cleared site data (120 MB freed)."], errors: [], disabled: false });
  });

  test("cancelled shows nothing", async () => {
    const r = await run(async () => ({ freedBytes: 0, cancelled: true }));
    expect(r.notices).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  test("a failure goes to the error bar", async () => {
    const r = await run(async () => {
      throw new RpcError(500, "internal", "x", "boom");
    });
    expect(r.errors).toEqual(["Could not clear site data: boom"]);
    expect(r.notices).toEqual([]);
  });
});
