import { afterEach, describe, expect, test } from "bun:test";
import type { SiteKnowledge } from "@kedalion/contract/browser";
import { config } from "../../../ui/src/core/config";
import { RpcError } from "../../../ui/src/core/rpc";
import { useDom } from "../../../ui/test/dom";
import { mountSiteKnowledge, originOnList } from "../../src/settings/knowledge";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const A = "https://a.example.com";
const B = "http://localhost:3000";

const seed = (): SiteKnowledge[] => [
  {
    origin: A,
    notes: [{ name: "login", text: "Use <b>SSO</b>", updatedAt: 1 }],
    targets: [{ name: "save", selector: "#save" }],
    extractors: [{ name: "row", fields: [{ name: "id", selector: ".id" }], updatedAt: 1 }],
  },
  { origin: B, notes: [{ name: "port", text: "3000", updatedAt: 1 }], targets: [], extractors: [] },
];

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  config.set({});
  document.body.innerHTML = "";
});

async function mount(opts: { sites?: string[]; fail?: string; confirm?: boolean; data?: SiteKnowledge[] } = {}) {
  config.set({ browser: { knowledgeSites: opts.sites ?? ["https://*.example.com", "http://localhost:*"] } });
  const calls: [string, unknown][] = [];
  const notices: string[] = [];
  const data = opts.data ?? seed();
  const host = document.createElement("div");
  document.body.append(host);
  stop = mountSiteKnowledge(host, {
    call: (async (name: string, input: unknown) => {
      if (name === "site.list") return { origins: structuredClone(data) };
      calls.push([name, input]);
      if (opts.fail) throw new RpcError(400, "invalid", "x", opts.fail);
      return name === "site.remove" ? { removed: 3 } : { ok: true };
    }) as never,
    notify: { notice: (t) => void notices.push(t), errorBar: () => {} },
    ask: { confirm: async () => ({ ok: opts.confirm ?? true }) },
  });
  await flush();
  const site = (origin: string) => host.querySelector<HTMLElement>(`[data-origin="${origin}"]`)!;
  const entry = (kind: string, name: string) => host.querySelector<HTMLElement>(`[data-kind="${kind}"][data-name="${name}"]`)!;
  const button = (root: HTMLElement, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === text)!;
  return { host, calls, notices, data, site, entry, button };
}

const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("focusout", { bubbles: true }));
};
const key = (el: HTMLElement, k: string, ctrlKey = false) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey, bubbles: true, cancelable: true }));

describe("site knowledge", () => {
  test("lists origins with counts and never parses entry text", async () => {
    const m = await mount();
    expect(m.site(A).querySelector(".nc-fold-note")!.textContent).toBe("1 note · 1 target · 1 extractor");
    expect(m.site(B).querySelector(".nc-fold-note")!.textContent).toBe("1 note · 0 targets · 0 extractors");
    expect(m.entry("note", "login").querySelector("input")!.value).toBe("Use <b>SSO</b>");
    expect(m.host.querySelector("b")).toBeNull();
  });

  test("search matches origin and entry name", async () => {
    const m = await mount();
    const search = m.host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const find = (q: string) => {
      search.value = q;
      search.dispatchEvent(new Event("input"));
    };
    find("save");
    expect([m.site(A).hidden, m.site(B).hidden]).toEqual([false, true]);
    expect([m.entry("target", "save").hidden, m.entry("note", "login").hidden]).toEqual([false, true]);
    find("localhost");
    expect([m.site(A).hidden, m.site(B).hidden]).toEqual([true, false]);
    find("zzz");
    expect(m.host.textContent).toContain("No site matches.");
  });

  test("edits each kind at once", async () => {
    const m = await mount();
    type(m.entry("note", "login").querySelector("input")!, "New text");
    const target = m.entry("target", "save");
    const select = target.querySelector("select")!;
    select.value = "label";
    select.dispatchEvent(new Event("change"));
    const area = m.entry("extractor", "row").querySelector("textarea")!;
    area.value = '[{"name":"n","text":"x"}]';
    key(area, "Enter", true);
    await flush();
    expect(m.calls).toEqual([
      ["site.set", { kind: "note", origin: A, name: "login", value: "New text" }],
      ["site.set", { kind: "target", origin: A, name: "save", value: { label: "#save" } }],
      ["site.set", { kind: "extractor", origin: A, name: "row", value: [{ name: "n", text: "x" }] }],
    ]);
  });

  test("adds a note", async () => {
    const m = await mount();
    const [name, text] = [...m.site(B).querySelectorAll<HTMLInputElement>(".br-kn-add input")];
    name!.value = "tip";
    text!.value = "Reload twice";
    key(text!, "Enter");
    await flush();
    expect(m.calls).toEqual([["site.set", { kind: "note", origin: B, name: "tip", value: "Reload twice" }]]);
    expect([name!.value, text!.value]).toEqual(["", ""]);
  });

  test("a server error stays under the field with the text, Esc reverts", async () => {
    const m = await mount({ fail: "A note is at most 500 characters" });
    const row = m.entry("note", "login");
    const input = row.querySelector("input")!;
    type(input, "long");
    await flush();
    expect(row.querySelector(".nc-field-error")!.textContent).toBe("A note is at most 500 characters");
    expect(input.value).toBe("long");
    key(input, "Escape");
    expect(input.value).toBe("Use <b>SSO</b>");
    expect(row.querySelector(".nc-field-error")!.textContent).toBe("");
  });

  test("bad JSON is refused without a call", async () => {
    const m = await mount();
    const row = m.entry("extractor", "row");
    const area = row.querySelector("textarea")!;
    type(area, "[{");
    await flush();
    expect(row.querySelector(".nc-field-error")!.textContent).toStartWith("Invalid JSON:");
    expect(area.value).toBe("[{");
    expect(m.calls).toEqual([]);
  });

  test("deletes one entry", async () => {
    const m = await mount();
    const row = m.entry("target", "save");
    m.data[0]!.targets = [];
    m.button(row, "Delete").click();
    await flush();
    expect(m.calls).toEqual([["site.remove", { kind: "target", origin: A, name: "save" }]]);
    expect(row.isConnected).toBe(false);
  });

  test("delete all asks first", async () => {
    const no = await mount({ confirm: false });
    no.button(no.site(A), "Delete all knowledge for this origin").click();
    await flush();
    expect(no.calls).toEqual([]);
    stop?.();
    const yes = await mount();
    yes.button(yes.site(A), "Delete all knowledge for this origin").click();
    await flush();
    expect(yes.calls).toEqual([["site.remove", { origin: A }]]);
    expect(yes.notices).toEqual([`Deleted 3 entries of ${A}.`]);
  });

  test("an origin off the list can only delete, and follows the setting", async () => {
    const m = await mount({ sites: ["http://localhost:*"] });
    const row = m.entry("note", "login");
    const off = () => m.site(A).querySelector<HTMLElement>(".br-kn-off")!.hidden;
    expect(off()).toBe(false);
    expect(row.querySelector("input")!.disabled).toBe(true);
    expect(m.button(m.site(A), "Add note").disabled).toBe(true);
    expect(m.button(row, "Delete").disabled).toBe(false);
    expect(m.entry("note", "port").querySelector("input")!.disabled).toBe(false);
    config.set({ browser: { knowledgeSites: [A] } });
    expect(off()).toBe(true);
    expect(row.querySelector("input")!.disabled).toBe(false);
  });

  test("wildcard match", () => {
    expect(originOnList(["https://*.atlassian.net"], "https://x.atlassian.net")).toBe(true);
    expect(originOnList(["https://*.atlassian.net"], "https://atlassian.net")).toBe(false);
    expect(originOnList(["HTTP://localhost:*"], "http://localhost:8080")).toBe(true);
    expect(originOnList(["https://a.com"], "https://aXcom")).toBe(false);
  });
});
