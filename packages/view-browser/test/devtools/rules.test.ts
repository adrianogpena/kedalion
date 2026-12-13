import type { BrowserRule } from "@kedalion/contract/browser";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { RpcError } from "../../../ui/src/core/rpc";
import { signal } from "../../../ui/src/core/signal";
import { mountRules } from "../../src/devtools/panes/rules";
import type { DevtoolsCtx, LogBook } from "../../src/devtools/types";
import { fakeCtx, tick } from "../state/fakes";

useDom();

const realSet = globalThis.setInterval;
const realClear = globalThis.clearInterval;
const timers = new Map<number, () => void>();
let nextTimer = 0;
const disposers: (() => void)[] = [];

beforeEach(() => {
  timers.clear();
  globalThis.setInterval = ((fn: () => void) => {
    timers.set(++nextTimer, fn);
    return nextTimer;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((id: number) => void timers.delete(id)) as unknown as typeof clearInterval;
});

afterEach(() => {
  for (const d of disposers.splice(0)) d();
  globalThis.setInterval = realSet;
  globalThis.clearInterval = realClear;
  document.body.replaceChildren();
});

const rule = (id: string, extra: Partial<BrowserRule> = {}): BrowserRule => ({ id, enabled: true, pattern: `*/${id}*`, action: "block", hits: 0, ...extra });

async function mount(initial: BrowserRule[] = [], refuse?: () => Error | undefined) {
  const server = { list: initial };
  const fake = fakeCtx({
    replies: {
      "rules.get": () => ({ rules: server.list.map((r) => ({ ...r })) }),
      "rules.set": (input) => {
        const e = refuse?.();
        if (e) throw e;
        server.list = input.rules as BrowserRule[];
        return { rules: server.list };
      },
    },
  });
  const visible = signal(true);
  const el = document.createElement("div");
  document.body.append(el);
  const dt: DevtoolsCtx = { browser: fake.ctx, logs: {} as LogBook, frontend: signal(true), show: () => {} };
  disposers.push(mountRules(el, dt, visible));
  await tick();

  const field = (name: string) => el.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  const type = (name: string, value: string) => {
    field(name).value = value;
    field(name).dispatchEvent(new Event("input", { bubbles: true }));
  };
  const add = async () => {
    el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await tick();
  };
  const rows = () => [...el.querySelectorAll<HTMLTableRowElement>("tbody tr")];
  const sets = () => fake.calls.filter((c) => c.name === "rules.set");
  return { ...fake, el, server, visible, field, type, add, rows, sets };
}

describe("rules pane", () => {
  test("shows the empty text and refuses an empty pattern", async () => {
    const m = await mount();
    expect(m.el.querySelector(".nc-devtools-msg")!.textContent).toBe("No rules. Rules apply to every tab.");
    expect(m.el.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    await m.add();
    expect(m.sets()).toHaveLength(0);
  });

  test("adds a block rule with a delay", async () => {
    const m = await mount();
    m.type("pattern", " *ads* ");
    m.type("delay", "90000");
    await m.add();
    expect(m.server.list).toEqual([{ id: expect.any(String), enabled: true, pattern: "*ads*", action: "block", delayMs: 60000 }]);
    expect(m.rows()[0]!.textContent).toContain("BlockedByClient");
    expect(m.rows()[0]!.textContent).toContain("60000 ms");
    expect(m.field("pattern").value).toBe("");
  });

  test("adds a mock and a modify rule", async () => {
    const m = await mount();
    m.type("pattern", "*a*");
    m.type("action", "mock");
    m.type("status", "404");
    m.type("body", "[1]");
    await m.add();
    m.type("pattern", "*b*");
    m.type("action", "modify");
    m.type("headers", "X-Debug: 1\nbroken\nAuthorization: a:b");
    await m.add();
    expect(m.server.list[0]).toMatchObject({ action: "mock", status: 404, contentType: "application/json", body: "[1]" });
    expect(m.server.list[1]).toMatchObject({ action: "modify", headers: { "X-Debug": "1", Authorization: "a:b" } });
    expect(m.server.list[1]!.body).toBeUndefined();
    expect(m.rows()).toHaveLength(2);
  });

  test("toggles and deletes on the list read just before", async () => {
    const m = await mount([rule("a"), rule("b")]);
    m.server.list = [...m.server.list, rule("tool")];
    const box = m.rows()[0]!.querySelector("input")!;
    box.checked = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
    expect(m.server.list.map((r) => [r.id, r.enabled])).toEqual([["a", false], ["b", true], ["tool", true]]);
    expect(m.rows()[0]!.hasAttribute("data-off")).toBe(true);

    m.rows()[1]!.querySelector<HTMLButtonElement>("[data-delete]")!.click();
    await tick();
    expect(m.server.list.map((r) => r.id)).toEqual(["a", "tool"]);
    expect(m.rows()).toHaveLength(2);
  });

  test("refuses the 51st rule before the call", async () => {
    const m = await mount(Array.from({ length: 50 }, (_, i) => rule(`r${i}`)));
    m.type("pattern", "*more*");
    await m.add();
    expect(m.sets()).toHaveLength(0);
    expect(m.notices).toEqual(["At most 50 rules."]);
    expect(m.field("pattern").value).toBe("*more*");
  });

  test("a refusal goes to the notice line and the list stays", async () => {
    const m = await mount([rule("a")], () => new RpcError(400, "invalid", "badRequest", "Bad rule."));
    m.type("pattern", "*x*");
    await m.add();
    expect(m.notices).toEqual(["Bad rule."]);
    expect(m.rows()).toHaveLength(1);
    expect(m.field("pattern").value).toBe("*x*");
  });

  test("refreshes hits only while visible", async () => {
    const m = await mount([rule("a")]);
    const first = m.rows()[0];
    m.server.list = [rule("a", { hits: 7 })];
    for (const fn of [...timers.values()]) fn();
    await tick();
    expect(m.rows()[0]).toBe(first!);
    expect(m.rows()[0]!.querySelector("td.num")!.textContent).toBe("7");

    m.visible.set(false);
    expect(timers.size).toBe(0);
    m.visible.set(true);
    expect(timers.size).toBe(1);
  });
});
