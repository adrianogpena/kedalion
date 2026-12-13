import { afterEach, describe, expect, test } from "bun:test";
import type { BrowserConsoleEntry, BrowserNetworkEntry } from "@kedalion/contract/browser";
import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { mountConsole } from "../../src/devtools/panes/console";
import type { LogBook } from "../../src/devtools/types";
import { fakeCtx, tick, type FakeCtxOverrides } from "../state/fakes";

useDom();

const disposers: (() => void)[] = [];
const copied: string[] = [];

afterEach(() => {
  for (const d of disposers.splice(0)) d();
  copied.length = 0;
  document.body.replaceChildren();
});

const tab = (id: string): BrowserTabInfo => ({ id, url: "http://x.test/", title: id }) as BrowserTabInfo;

const entry = (id: number, level: BrowserConsoleEntry["level"], text: string, extra: Partial<BrowserConsoleEntry> = {}): BrowserConsoleEntry => ({ id, ts: id * 1000, level, text, args: [], ...extra });

function mount(opts: { overrides?: FakeCtxOverrides; frontend?: boolean } = {}) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
  const f = fakeCtx(opts.overrides);
  f.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "a" });
  const cleared: string[] = [];
  const preserved: boolean[] = [];
  const shown: string[] = [];
  const logs: LogBook = {
    console: signal<BrowserConsoleEntry[]>([]),
    network: signal<BrowserNetworkEntry[]>([]),
    preserve: signal(false),
    errorCount: signal(0),
    setActive() {},
    clear: async (kind) => void cleared.push(kind),
    setPreserve: async (on) => void preserved.push(on),
    dispose() {},
  };
  const frontend = signal(opts.frontend ?? true);
  const el = document.createElement("div");
  document.body.append(el);
  disposers.push(mountConsole(el, { browser: f.ctx, logs, frontend, show: (p) => void shown.push(p) }, signal(true)));
  const q = <E extends HTMLElement = HTMLElement>(sel: string): E => el.querySelector<E>(sel)!;
  const texts = () => [...el.querySelectorAll(".nc-devtools-text")].map((n) => n.textContent);
  const prompt = q<HTMLTextAreaElement>("textarea");
  const key = (k: string) => prompt.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const type = async (text: string) => {
    prompt.value = text;
    key("Enter");
    await tick();
  };
  return { ...f, el, q, texts, logs, frontend, cleared, preserved, shown, prompt, key, type };
}

describe("console pane", () => {
  test("level and text filter", () => {
    const m = mount();
    expect(m.el.textContent).toContain("No console messages.");
    m.logs.console.set([entry(1, "debug", "dbg"), entry(2, "log", "hello"), entry(3, "warn", "Careful"), entry(4, "error", "boom", { stack: "at f (x.js:1)" })]);
    expect(m.texts()).toEqual(["dbg", "hello", "Careful", "boom\nat f (x.js:1)"]);
    expect(m.q('li[data-key="3"]').dataset.l).toBe("warn");
    const level = m.q<HTMLSelectElement>("[data-level]");
    for (const [value, count] of [["info", 3], ["warn", 2], ["error", 1]] as const) {
      level.value = value;
      level.dispatchEvent(new Event("change"));
      expect(m.texts().length).toBe(count);
    }
    level.value = "verbose";
    level.dispatchEvent(new Event("change"));
    const filter = m.q<HTMLInputElement>('input[type="search"]');
    filter.value = "care";
    filter.dispatchEvent(new Event("input"));
    expect(m.texts()).toEqual(["Careful"]);
    filter.value = "nothing";
    filter.dispatchEvent(new Event("input"));
    expect(m.el.textContent).toContain("No messages match the filters.");
  });

  test("mark counts errors since it and resets on a cleared log only", () => {
    const m = mount();
    const old = entry(1, "error", "old");
    m.logs.console.set([old]);
    m.q('[data-a="mark"]').click();
    const since = () => m.q(".br-dt-since").textContent;
    expect(since()).toBe("0 errors since mark");
    const fresh = entry(2, "error", "new", { ts: Date.now() + 10 });
    m.logs.console.set([old, fresh]);
    expect(since()).toBe("1 error since mark");

    m.push({ type: "logsCleared", tab: "a", kind: "console" });
    m.logs.console.set([{ ...old }, fresh]);
    expect(since()).toBe("1 error since mark");

    m.push({ type: "logsCleared", tab: "a", kind: "console" });
    m.logs.console.set([]);
    expect(since()).toBe("");
  });

  test("preserve follows the server", () => {
    const m = mount();
    const box = m.q<HTMLInputElement>("[data-preserve]");
    box.click();
    expect(m.preserved).toEqual([true]);
    expect(box.checked).toBe(false);
    m.logs.preserve.set(true);
    expect(box.checked).toBe(true);
  });

  test("clear empties the server log, the prompt rows and the mark", async () => {
    const m = mount({ overrides: { replies: { eval: { ok: true, text: "2", type: "number" } } } });
    m.q('[data-a="mark"]').click();
    await m.type("1+1");
    expect(m.texts()).toEqual(["> 1+1", "< 2"]);
    m.q('[data-a="clear"]').click();
    expect(m.cleared).toEqual(["console"]);
    expect(m.texts()).toEqual([]);
    expect(m.q(".br-dt-since").textContent).toBe("");
  });

  test("copy a row with its stack", async () => {
    const m = mount();
    m.logs.console.set([entry(1, "error", "boom", { stack: "at f" })]);
    m.q("[data-copy]").click();
    await tick();
    expect(copied).toEqual(["boom\nat f"]);
    expect(m.notices).toEqual(["Copied"]);
  });

  test("requests started up to 2000 ms before an error", () => {
    const m = mount();
    const req = (id: number, startedAt: number): BrowserNetworkEntry => ({ id, requestId: `${id}`, method: "GET", url: "http://x.test/", size: 0, done: true, startedAt }) as BrowserNetworkEntry;
    m.logs.network.set([req(1, 7999), req(2, 8000), req(3, 10000), req(4, 10001)]);
    m.logs.console.set([entry(10, "error", "boom")]);
    expect(m.q(".nc-devtools-req").textContent).toBe("2 req");
  });

  test("source is a button with the frontend and plain text without", () => {
    const m = mount();
    m.logs.console.set([entry(1, "log", "x", { source: { url: "http://x.test/js/app.js", line: 7 } })]);
    const button = m.q("button.nc-devtools-src");
    expect(button.textContent).toBe("app.js:7");
    button.click();
    expect(m.shown).toEqual(["sources"]);
    m.frontend.set(false);
    expect(m.el.querySelector("button.nc-devtools-src")).toBeNull();
    expect(m.q("span.nc-devtools-src").textContent).toBe("app.js:7");
  });

  test("prompt result, paused page and thrown call", async () => {
    let n = 0;
    const m = mount({
      overrides: {
        replies: {
          eval: () => {
            n++;
            if (n === 1) return { ok: true, text: '"ok"', type: "string" };
            if (n === 2) return { ok: false, text: "page is paused", type: "error" };
            throw new RpcError(404, "notfound", "notfound", "No such tab");
          },
        },
      },
    });
    await m.type("a");
    await m.type("b");
    await m.type("c");
    expect(m.calls.find((c) => c.name === "eval")!.input).toEqual({ tab: "a", expression: "a" });
    expect(m.texts()).toEqual(["> a", '< "ok"', "> b", "page is paused", "> c", "No such tab"]);
    expect([...m.el.querySelectorAll('li[data-l="error"] .nc-devtools-text')].map((e) => e.textContent)).toEqual(["page is paused", "No such tab"]);
  });

  test("history keys", async () => {
    const m = mount();
    await m.type("one");
    await m.type("two");
    const up = () => {
      m.prompt.setSelectionRange(0, 0);
      m.key("ArrowUp");
    };
    up();
    expect(m.prompt.value).toBe("two");
    up();
    expect(m.prompt.value).toBe("one");
    up();
    expect(m.prompt.value).toBe("");
    up();
    m.prompt.setSelectionRange(3, 3);
    m.key("ArrowDown");
    expect(m.prompt.value).toBe("");
  });

  test("a tab change drops the prompt rows and the mark, also a pending one", async () => {
    let answer!: () => void;
    const m = mount({ overrides: { replies: { eval: () => new Promise((r) => (answer = () => r({ ok: true, text: "late", type: "string" }))) } } });
    m.q('[data-a="mark"]').click();
    await m.type("slow");
    expect(m.texts()).toEqual(["> slow"]);
    m.push({ type: "tabs", tabs: [tab("a"), tab("b")], active: "b" });
    answer();
    await tick();
    expect(m.texts()).toEqual([]);
    expect(m.q(".br-dt-since").textContent).toBe("");
  });
});
