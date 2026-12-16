import { afterEach, expect, test } from "bun:test";
import type { AccountUsage, AgentsUsage, BudgetView, Totals } from "@kedalion/contract/agents";
import { config } from "../../../ui/src/core/config";
import { useDom } from "../../../ui/test/dom";
import { createCtx } from "../../src/ctx";
import { createAgentsStore } from "../../src/state/store";
import { mountUsageCard } from "../../src/usage/card";
import {
  STALE_MS,
  cacheState,
  compactParts,
  costTrend,
  isStale,
  liveLimit,
  money,
  pickAccount,
  pickBudget,
  shortDuration,
  thresholdPair,
  tone,
} from "../../src/usage/format";
import { mountUsageView } from "../../src/usage/view";

useDom();

const totals = (usd: number): Totals => ({ input: 1000, output: 2000, cacheWrite: 300, cacheRead: 4000, usd });

function account(over: Partial<AccountUsage> = {}): AccountUsage {
  return {
    id: "a1",
    label: "me",
    planKind: "subscription",
    detectedPlanKind: "subscription",
    limits: { fiveHour: { percent: 73, resetsAt: Date.now() + 3_600_000 }, sevenDay: { percent: 12, resetsAt: Date.now() + 86_400_000 } },
    latest: { model: "Opus", effort: "high", version: "2.1.0", contextPercent: 42, startupContextPercent: null, cacheState: null, ageMs: 1000 },
    summary: { today: totals(4.82), last7: totals(20), last30: totals(80) },
    ...over,
  };
}

function usage(over: Partial<AgentsUsage> = {}): AgentsUsage {
  return {
    display: { currency: "USD", rate: 1, noRate: false },
    accounts: [account()],
    totals: { today: totals(4.82), last7: totals(20), last30: totals(80) },
    daily: Array.from({ length: 30 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, usd: i / 10 })),
    burnPerHour: 0.5,
    top: { sessions: [{ account: "a1", session: "s1", project: "p", usd: 3 }], projects: [{ key: "p", label: "p", usd: 3 }], models: [{ model: "Opus", usd: 3 }] },
    spend: { day: 4.82, month: 50, byProject: {} },
    accountCost: { a1: { today: 4.82, yesterday: 4.3 } },
    budgets: [],
    calibration: [],
    otherUsage: [],
    unpriced: { tokens: 0, models: [] },
    ...over,
  };
}

function budget(over: Partial<BudgetView>): BudgetView {
  return { id: "b", account: "a1", project: null, amount: 100, currency: "USD", period: "month", resetDay: 1, warnAt: 80, critAt: 100, spent: 62, percent: 62, daysLeft: 10, projection: 90, perDayToStay: 3, noRate: false, cycleStart: "", cycleEnd: "", ...over };
}

afterEach(() => {
  config.set({});
  document.body.replaceChildren();
});

test("money format rules", () => {
  expect(money(1234.5)).toBe("$1,234.50");
  expect(money(0.001)).toBe("<$0.01");
  expect(money(undefined)).toBe("—");
  expect(money(-3)).toBe("$0.00");
  expect(money(10, "EUR")).toBe("€10.00");
});

test("cost trend", () => {
  expect(costTrend(5, 4)).toEqual({ dir: "up", pct: 25 });
  expect(costTrend(1, 4)).toEqual({ dir: "down", pct: 75 });
  expect(costTrend(4, 4.001)).toEqual({ dir: "flat" });
  expect(costTrend(4, 0)).toEqual({ dir: "up" });
  expect(costTrend(4, undefined)).toBeUndefined();
});

test("short duration, cache state, live limit", () => {
  expect(shortDuration(45_000)).toBe("45s");
  expect(shortDuration(12 * 60_000)).toBe("12m");
  expect(shortDuration(3 * 3_600_000)).toBe("3h");
  expect(shortDuration(72 * 3_600_000)).toBe("3d");
  expect(cacheState({ lastRequestAt: 0, ttlMs: 300_000 }, 61_000)).toEqual({ warm: true, minutesLeft: 4 });
  expect(cacheState({ lastRequestAt: 0, ttlMs: 300_000 }, 400_000)).toEqual({ warm: false, since: "6m" });
  expect(liveLimit({ percent: 5, resetsAt: 100 }, 200)).toBeUndefined();
  expect(liveLimit({ percent: 5, resetsAt: null }, 200)).toBeDefined();
});

test("threshold tones and invalid pairs", () => {
  const t = { context: [20, 50], fiveHour: [50, 80], sevenDay: [70, 90] } as const;
  expect(tone("fiveHour", 49, t)).toBe("ok");
  expect(tone("fiveHour", 50, t)).toBe("warn");
  expect(tone("fiveHour", 80, t)).toBe("crit");
  expect(thresholdPair("context", 60, 40)).toEqual([20, 50]);
  expect(thresholdPair("context", 10, 30)).toEqual([10, 30]);
});

test("stale mark threshold", () => {
  expect(isStale(STALE_MS)).toBe(false);
  expect(isStale(STALE_MS + 1)).toBe(true);
  expect(isStale(undefined)).toBe(false);
});

test("budget pick and compact parts", () => {
  const picked = pickBudget([budget({ id: "x", percent: 40 }), budget({ id: "y", percent: 62, account: "" }), budget({ id: "z", percent: 99, project: "p" })], "a1");
  expect(picked?.id).toBe("y");
  expect(compactParts({ kind: "subscription", today: "$4.82", context: 42, fiveHour: 73, sevenDay: 12 }).join(" · ")).toBe("today $4.82 · ctx 42% · 5h 73% · 7d 12%");
  expect(compactParts({ kind: "budget", context: 42, fiveHour: 73, budget: { period: "month", percent: 62 } }).join(" · ")).toBe("ctx 42% · month 62%");
  expect(compactParts({ kind: "both", fiveHour: 1, budget: { period: "week", percent: 5 } })).toEqual(["5h 1%", "week 5%"]);
});

test("account pick", () => {
  const a = account({ id: "a" });
  const b = account({ id: "b", latest: { ...account().latest!, ageMs: 5 } });
  expect(pickAccount([a, b], "a", undefined)?.id).toBe("a");
  expect(pickAccount([a, b], undefined, "a")?.id).toBe("a");
  expect(pickAccount([a, b], undefined, undefined)?.id).toBe("b");
});

test("card shows meters, compact line and hides with usage.show off", () => {
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const host = document.createElement("div");
  document.body.append(host);
  const stop = mountUsageCard(host, ctx);
  expect(host.textContent).toContain("no data");
  ctx.store.usage.set(usage());
  expect(host.querySelectorAll(".nc-meter").length).toBe(3);
  expect(host.querySelector(".nc-tone-warn")).not.toBeNull();
  config.set({ usage: { compact: true } });
  expect(host.querySelector(".ag-ucompact")?.textContent).toBe("today $4.82 · 5h 73% · 7d 12%");
  config.set({ usage: { show: false } });
  expect((host.querySelector(".ag-ucard") as HTMLElement).hidden).toBe(true);
  stop();
  expect(host.children.length).toBe(0);
});

test("card: stale reading is dimmed, past reset shows a dash", () => {
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const host = document.createElement("div");
  document.body.append(host);
  const stale = account();
  stale.latest = { ...stale.latest!, ageMs: STALE_MS + 60_000 };
  stale.limits.sevenDay = { percent: 12, resetsAt: Date.now() - 1000 };
  ctx.store.usage.set(usage({ accounts: [stale] }));
  mountUsageCard(host, ctx);
  expect(host.querySelectorAll(".ag-stale").length).toBe(1);
  expect(host.textContent).toContain("—");
});

test("usage view: loading, data, empty", () => {
  const ctx = createCtx(createAgentsStore({ onTopic: () => () => {}, call: (async () => ({})) as never }));
  const host = document.createElement("div");
  document.body.append(host);
  mountUsageView(host, ctx);
  expect(host.textContent).toContain("Loading");
  ctx.store.usage.set(usage());
  expect(host.querySelectorAll(".nc-bars-bar").length).toBe(30);
  expect(host.querySelector(".nc-bars-bar[data-mark]")).not.toBeNull();
  expect(host.textContent).toContain("By session");
  ctx.store.usage.set(usage({ totals: { today: totals(0), last7: totals(0), last30: totals(0) } }));
  expect(host.textContent).toContain("No usage data yet.");
});
