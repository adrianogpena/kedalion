import { afterEach, describe, expect, test } from "bun:test";
import { settingsPages } from "../../../ui/src/core/registry";
import { buildRow } from "../../../ui/src/settings/model";
import { rowHtml } from "../../../ui/src/settings/render";
import { pageOf, rowExtras } from "../../../ui/src/settings/row-extras";
import { useDom } from "../../../ui/test/dom";
import { AGENTS_KEYS, AGENTS_PAGE, USAGE_KEYS, USAGE_PAGE, registerAgentsSettings } from "../../src/settings";
import { mountBudgets } from "../../src/settings/budgets";
import { pairFallsBack } from "../../src/settings/rows";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

let off: (() => void) | undefined;
afterEach(() => {
  off?.();
  off = undefined;
});

describe("registry", () => {
  test("holds the agents and usage pages with their keys", () => {
    off = registerAgentsSettings();
    const pages = settingsPages.get();
    const a = pages.find((p) => p.id === AGENTS_PAGE)!;
    const u = pages.find((p) => p.id === USAGE_PAGE)!;
    expect(a.keys).toEqual([...AGENTS_KEYS]);
    expect(a.keys).toContain("agents.hooks.onError");
    expect(a.keys).toContain("agents.claudeArgs");
    expect(u.parent).toBe("agents");
    expect(u.keys).toEqual([...USAGE_KEYS]);
    expect(typeof u.mount).toBe("function");
    for (const k of AGENTS_KEYS) expect(pageOf(k)).toBe("agents");
    for (const k of USAGE_KEYS) expect(pageOf(k)).toBe("agents.usage");
    expect(pageOf("agents.accounts.showOwner")).toBe("agents.accounts");
  });

  test("unregister removes pages and extras", () => {
    const stop = registerAgentsSettings();
    stop();
    expect(settingsPages.get().some((p) => p.id === AGENTS_PAGE)).toBe(false);
    expect(rowExtras["agents.softCap"]).toBeUndefined();
  });
});

describe("hook rows", () => {
  const field = (key: string) => ({ key, label: key, schema: { type: "string" }, default: "" }) as never;
  const state = (approvals: { key: string; entry?: string }[], value: unknown) => ({
    get: () => undefined,
    value: () => value,
    drafts: new Map(),
    problems: new Map(),
    approvals,
    running: new Map(),
  });

  test("an unapproved hook shows Not approved and Allow", () => {
    off = registerAgentsSettings();
    const row = buildRow(field("agents.hooks.onDone"), "Hooks");
    const out = String(rowHtml(row, state([{ key: "notify-send done" }], "notify-send done ")));
    expect(out).toContain("Not approved");
    expect(out).toContain('data-act="allow"');
    expect(out).toContain('data-arg="agents.hooks.onDone"');
  });

  test("an approved hook has no badge", () => {
    off = registerAgentsSettings();
    const row = buildRow(field("agents.hooks.onDone"), "Hooks");
    const out = String(rowHtml(row, state([], "notify-send done")));
    expect(out).not.toContain("Not approved");
  });

  test("claudeCommand matches only its own prefix", () => {
    off = registerAgentsSettings();
    const ex = rowExtras["agents.claudeCommand"]!;
    expect(ex.approval!({ key: "claudeCommand:/x/claude" }, "/x/claude")).toBe(true);
    expect(ex.approval!({ key: "claudeArgs:[]" }, "/x/claude")).toBe(false);
  });
});

describe("thresholds", () => {
  test("a pair whose crit is not above warn falls back", () => {
    expect(pairFallsBack(50, 50)).toBe(true);
    expect(pairFallsBack(50, 40)).toBe(true);
    expect(pairFallsBack(50, 80)).toBe(false);
  });

  test("fallbackRate shows only while the currency is not USD", () => {
    off = registerAgentsSettings();
    const when = rowExtras["usage.fallbackRate"]!.when!;
    expect(when((k) => (k === "usage.currency" ? "USD" : undefined))).toBe(false);
    expect(when((k) => (k === "usage.currency" ? "BRL" : undefined))).toBe(true);
  });
});

describe("budgets editor", () => {
  const VIEW = {
    id: "b1",
    account: "",
    project: null,
    amount: 50,
    currency: "USD",
    period: "week",
    resetDay: 1,
    warnAt: 80,
    critAt: 100,
    spent: 20,
    percent: 40,
    daysLeft: 3,
    projection: 45,
    perDayToStay: 10,
    noRate: false,
    cycleStart: "",
    cycleEnd: "",
  };

  function setup(initial: unknown[] = [VIEW]) {
    let list = [...initial];
    const calls: { name: string; input: any }[] = [];
    const errors: (string | undefined)[] = [];
    const call = (async (name: string, input: any) => {
      calls.push({ name, input });
      switch (name) {
        case "budget.list":
          return { budgets: list };
        case "accounts.list":
          return { accounts: [{ id: ".claude", label: "me@x.com" }], active: ".claude" };
        case "projects.list":
          return { projects: [{ key: "/p/a", path: "/p/a", name: "a", position: 0 }] };
        case "budget.put":
          list = [...list.filter((b: any) => b.id !== (input.id ?? "n1")), { ...VIEW, ...input, id: input.id ?? "n1" }];
          return { ok: true, id: input.id ?? "n1" };
        case "budget.delete":
          list = list.filter((b: any) => b.id !== input.id);
          return { ok: true };
      }
      throw new Error(name);
    }) as never;
    const host = document.createElement("div");
    document.body.append(host);
    const stop = mountBudgets(host, { call, notify: { errorBar: (_k: string, t?: string) => void errors.push(t) } as never });
    return { host, calls, errors, stop };
  }

  test("lists the budgets from budget.list", async () => {
    const { host, calls, stop } = setup();
    await flush();
    expect(calls.map((c) => c.name)).toContain("budget.list");
    expect(host.querySelectorAll(".ag-budget").length).toBe(1);
    expect(host.querySelector<HTMLInputElement>("#bd-amount-0")!.value).toBe("50");
    stop();
  });

  test("adding a budget puts it", async () => {
    const { host, calls, stop } = setup([]);
    await flush();
    host.querySelector<HTMLElement>("[data-add]")!.click();
    expect(host.querySelectorAll(".ag-budget").length).toBe(1);
    const amount = host.querySelector<HTMLInputElement>("#bd-amount-0")!;
    amount.value = "75";
    amount.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    const put = calls.find((c) => c.name === "budget.put")!;
    expect(put.input).toMatchObject({ account: "", amount: 75, currency: "USD", period: "week", resetDay: 1, warnAt: 80, critAt: 100 });
    expect(put.input.id).toBeUndefined();
    stop();
  });

  test("editing a saved budget puts it with its id", async () => {
    const { host, calls, stop } = setup();
    await flush();
    const warn = host.querySelector<HTMLInputElement>("#bd-warnAt-0")!;
    warn.value = "70";
    warn.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(calls.find((c) => c.name === "budget.put")!.input).toMatchObject({ id: "b1", warnAt: 70 });
    stop();
  });

  test("critical not above warn is not sent", async () => {
    const { host, calls, stop } = setup();
    await flush();
    const crit = host.querySelector<HTMLInputElement>("#bd-critAt-0")!;
    crit.value = "60";
    crit.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(calls.some((c) => c.name === "budget.put")).toBe(false);
    expect(host.querySelector(".nc-field-error")!.textContent).toContain("Critical must be above warn");
    stop();
  });

  test("Remove deletes the budget", async () => {
    const { host, calls, stop } = setup();
    await flush();
    host.querySelector<HTMLElement>("[data-rm]")!.click();
    await flush();
    expect(calls.find((c) => c.name === "budget.delete")!.input).toEqual({ id: "b1" });
    expect(host.querySelectorAll(".ag-budget").length).toBe(0);
    stop();
  });

  test("a zero amount deletes a saved budget", async () => {
    const { host, calls, stop } = setup();
    await flush();
    const amount = host.querySelector<HTMLInputElement>("#bd-amount-0")!;
    amount.value = "0";
    amount.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(calls.some((c) => c.name === "budget.delete")).toBe(true);
    expect(calls.some((c) => c.name === "budget.put")).toBe(false);
    stop();
  });
});
