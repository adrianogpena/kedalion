import type { BrowserNetworkEntry } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { afterEach, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { signal } from "../../../ui/src/core/signal";
import { mountNetwork } from "../../src/devtools/panes/network";
import type { DetailDeps } from "../../src/devtools/panes/detail";
import type { DevtoolsCtx, LogBook } from "../../src/devtools/types";
import { fakeCtx, tick, type FakeCtxOverrides } from "../state/fakes";

useDom();

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  document.body.replaceChildren();
});

const debounce = () => new Promise<void>((r) => setTimeout(r, 340));

const entry = (id: number, extra: Partial<BrowserNetworkEntry> = {}): BrowserNetworkEntry => ({
  id,
  requestId: `r${id}`,
  method: "GET",
  url: `https://x.test/item${id}`,
  status: 200,
  type: "fetch",
  size: 10,
  timing: 5,
  done: true,
  ...extra,
});

const pending = (id: number, ageSecs: number): BrowserNetworkEntry => {
  const e = entry(id, { done: false, startedAt: Date.now() - ageSecs * 1000 });
  delete e.status;
  delete e.timing;
  return e;
};

async function mount(entries: BrowserNetworkEntry[], replies: FakeCtxOverrides["replies"] = {}) {
  const fake = fakeCtx({ replies: { "network.ops": { ops: {}, matches: null }, ...replies } });
  const network = signal(entries);
  const preserve = signal(false);
  const logCalls: string[] = [];
  const logs = {
    network,
    preserve,
    clear: async (kind: string) => void logCalls.push(`clear ${kind}`),
    setPreserve: async (on: boolean) => void logCalls.push(`preserve ${on}`),
  } as unknown as LogBook;
  const show = (active: string) => fake.push({ type: "tabs", tabs: [{ id: "a" }, { id: "b" }] as BrowserTabInfo[], active });
  show("a");
  await tick();

  const el = document.createElement("div");
  document.body.append(el);
  const dt: DevtoolsCtx = { browser: fake.ctx, logs, frontend: signal(true), show: () => {} };
  const visible = signal(true);
  let deps: DetailDeps | undefined;
  const curled: number[] = [];
  disposers.push(
    mountNetwork(el, dt, visible, {
      mountNetworkDetail: (_el, _dt, d) => {
        deps = d;
        return () => {};
      },
      copyAsCurl: async (_dt, e) => void curled.push(e.id),
    }),
  );

  const q = <E extends HTMLElement = HTMLInputElement>(s: string) => el.querySelector<E>(s)!;
  const rows = () => [...el.querySelectorAll<HTMLElement>("tbody tr")];
  const ids = () => rows().map((r) => Number(r.dataset.key));
  const fire = (selector: string, type: string, value?: string | boolean) => {
    const input = q(selector);
    if (typeof value === "string") input.value = value;
    if (typeof value === "boolean") input.checked = value;
    input.dispatchEvent(new Event(type, { bubbles: true }));
  };
  const click = (selector: string) => q<HTMLButtonElement>(selector).click();
  const opsCalls = () => fake.calls.filter((c) => c.name === "network.ops").map((c) => c.input as { tab: string; text?: string });
  return { ...fake, el, q, rows, ids, fire, click, opsCalls, network, preserve, visible, logCalls, curled, show, deps: () => deps! };
}

describe("network pane", () => {
  const mixed = () => [
    entry(1, { type: "document", url: "https://x.test/page" }),
    entry(2, { type: "script", url: "https://x.test/app.js" }),
    entry(3, { type: "xhr", url: "https://x.test/api/app" }),
    entry(4, { type: "image", url: "https://x.test/a.png", status: 404 }),
    entry(5, { type: "stylesheet" }),
    entry(6, { type: "font" }),
  ];

  test("filters by type and URL, together", async () => {
    const m = await mount(mixed());
    for (const [type, want] of [["xhr", [3]], ["doc", [1]], ["js", [2]], ["css", [5]], ["img", [4]], ["other", [6]], ["all", [1, 2, 3, 4, 5, 6]]] as const) {
      m.fire("[data-type]", "change", type);
      expect(m.ids()).toEqual([...want]);
    }
    m.fire("[data-url]", "input", "APP");
    expect(m.ids()).toEqual([2, 3]);
    expect(m.el.querySelector("tbody mark")?.textContent).toBe("app");
    m.fire("[data-type]", "change", "js");
    expect(m.ids()).toEqual([2]);
    m.fire("[data-url]", "input", "nothing");
    expect(m.ids()).toEqual([]);
    expect(m.q(".nc-devtools-msg").hidden).toBe(false);
    expect(m.q("table").hidden).toBe(true);
  });

  test("marks the latest request and filters since it", async () => {
    const m = await mount([entry(1), entry(2)]);
    expect(m.q("[data-since]").disabled).toBe(true);
    m.click("[data-mark]");
    m.network.set([entry(1), entry(2), entry(3)]);
    expect(m.q("[data-after]").textContent).toBe("1 after mark");
    m.fire("[data-since]", "change", true);
    expect(m.ids()).toEqual([3]);
  });

  test("shows pending requests, their age and the stuck ones", async () => {
    const m = await mount([entry(1), pending(2, 3), pending(3, 30)]);
    m.fire("[data-pendonly]", "change", true);
    expect(m.ids()).toEqual([2, 3]);
    expect(m.rows().map((r) => r.hasAttribute("data-stuck"))).toEqual([false, true]);
    expect(m.rows()[1]!.children[5]!.textContent).toBe("30 s");
    expect(m.rows()[1]!.children[2]!.textContent).toBe("(pending)");
    m.fire("[data-secs]", "input", "2");
    expect(m.rows().map((r) => r.hasAttribute("data-stuck"))).toEqual([true, true]);
    await new Promise((r) => setTimeout(r, 1100));
    expect(m.rows()[1]!.children[5]!.textContent).toBe("31 s");
  });

  test("fills Operations and drops late body search answers", async () => {
    const waiting: ((v: { ops: Record<string, string>; matches: number[] | null }) => void)[] = [];
    const m = await mount([entry(1), entry(2)], { "network.ops": () => new Promise((r) => waiting.push(r)) });
    await debounce();
    waiting[0]!({ ops: { "1": "query Users" }, matches: null });
    await tick();
    expect(m.rows()[0]!.children[6]!.textContent).toBe("query Users");

    m.fire("[data-body]", "input", "abc");
    await debounce();
    m.fire("[data-body]", "input", "abcd");
    await debounce();
    expect(m.opsCalls().slice(1)).toEqual([{ tab: "a", text: "abc" }, { tab: "a", text: "abcd" }]);
    waiting[2]!({ ops: {}, matches: [2] });
    await tick();
    waiting[1]!({ ops: {}, matches: [1] });
    await tick();
    expect(m.ids()).toEqual([2]);
    m.fire("[data-body]", "input", "");
    expect(m.ids()).toEqual([1, 2]);
  });

  test("asks again once when the list changes and drops another tab's answer", async () => {
    const waiting: ((v: { ops: Record<string, string>; matches: null }) => void)[] = [];
    const m = await mount([entry(1)], { "network.ops": () => new Promise((r) => waiting.push(r)) });
    m.network.set([entry(1), entry(2)]);
    m.network.set([entry(1), entry(2), entry(3)]);
    await debounce();
    expect(m.opsCalls().length).toBe(1);
    m.show("b");
    await tick();
    waiting[0]!({ ops: { "1": "old tab" }, matches: null });
    await tick();
    expect(m.rows()[0]!.children[6]!.textContent).toBe("");
  });

  test("says where the HAR went, or why not", async () => {
    let fail = false;
    const m = await mount([entry(1)], {
      "har.export": () => {
        if (fail) throw new Error("disk full");
        return { path: "C:/d/x.har", count: 1 };
      },
    });
    expect(m.q("[data-har]").title).toContain("cookies and Authorization");
    m.click("[data-har]");
    await tick();
    expect(m.notices).toEqual(["HAR saved: C:/d/x.har"]);
    fail = true;
    m.click("[data-har]");
    await tick();
    expect(m.errors).toEqual(["disk full"]);
  });

  test("opens the row menu by key", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
    const m = await mount([entry(1)]);
    const open = () => {
      m.rows()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
      return [...document.querySelectorAll<HTMLButtonElement>(".br-menu .nc-menu-item")];
    };
    expect(open().map((b) => b.textContent)).toEqual(["Show details", "Copy address", "Copy as cURL"]);
    open()[1]!.click();
    await tick();
    expect(copied).toEqual(["https://x.test/item1"]);
    expect(m.notices).toEqual(["Copied"]);
    open()[2]!.click();
    expect(m.curled).toEqual([1]);
    open()[0]!.click();
    expect(m.deps().entry.get()?.id).toBe(1);
  });

  test("keeps the selection over updates and closes it when the entry goes", async () => {
    const m = await mount([entry(1), entry(2)]);
    m.rows()[1]!.click();
    expect(m.q(".nc-devtools-detail").hidden).toBe(false);
    const updated = entry(2, { status: 500 });
    m.network.set([entry(1), updated, entry(3)]);
    expect(m.deps().entry.get()).toBe(updated);
    expect(m.rows()[1]!.getAttribute("aria-current")).toBe("true");
    m.network.set([entry(1)]);
    expect(m.deps().entry.get()).toBeUndefined();
    expect(m.q(".nc-devtools-detail").hidden).toBe(true);
  });

  test("clears, follows Preserve and resets on a tab change", async () => {
    const m = await mount([entry(1), entry(2)]);
    m.fire("[data-preserve]", "change", true);
    expect(m.q("[data-preserve]").checked).toBe(false);
    m.preserve.set(true);
    expect(m.q("[data-preserve]").checked).toBe(true);

    m.click("[data-mark]");
    m.rows()[0]!.click();
    m.show("b");
    await tick();
    expect(m.deps().entry.get()).toBeUndefined();
    expect(m.q("[data-after]").textContent).toBe("");

    m.rows()[0]!.click();
    m.click("[data-clear]");
    expect(m.deps().entry.get()).toBeUndefined();
    expect(m.logCalls).toEqual(["preserve true", "clear network"]);
  });
});
