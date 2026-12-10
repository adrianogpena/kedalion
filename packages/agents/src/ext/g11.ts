// g11: pricing, rate limits, budgets/calibration/other usage, usage object.
// Spec: agents.md L148-157 (§ Usage, pricing, limits), L158-167 (§ Budgets, calibration, plan kind),
// L168-173 (§ Usage breakdown), L86-108 (§ Tables: ledger, budget, *_fired, fx_updates), L183-212 (`usage.*` defaults).
// OLD: kedalion/packages/view-agents/src/server/pricing.ts, usage-breakdown.ts (summarize L75-116, spendOf L117-137),
// limit-alerts.ts, panels/usage.ts L12-104 (old rules; the spec wins).
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { Latest, UsageSnapshot, UsageToast } from "../types";

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function cost(_model: string, _tokens: TokenCounts, _day: string): TokenCounts | undefined {
  return notImplemented("g11");
}

export function checkLimits(_db: Db, _snap: UsageSnapshot, _now: number): UsageToast[] {
  return notImplemented("g11");
}

export function checkBudgets(_db: Db, _snap: UsageSnapshot, _now: number): UsageToast[] {
  return notImplemented("g11");
}

export function detectPlanKind(_configDir: string): "subscription" | "budget" | undefined {
  return notImplemented("g11");
}

export interface BudgetStore {
  list(snap: UsageSnapshot, now: number): unknown[];
  put(input: unknown): { ok: true } | { ok: false; error: "invalid" };
  delete(id: string): boolean;
  dropAccount(account: string): void;
  calibration: { put(input: unknown): { ok: true } | { ok: false; error: "invalid" | "noUsage" }; clear(input: unknown): void };
  otherUsage: { put(input: unknown): { ok: true } | { ok: false; error: "invalid" }; clear(input: unknown): void };
}

export function createBudgetStore(_db: Db): BudgetStore {
  return notImplemented("g11");
}

export function rateFor(_db: Db, _pair: string, _day: string): number | undefined {
  return notImplemented("g11");
}

export function buildUsage(_db: Db, _input: { snap: UsageSnapshot; latest: ReadonlyMap<string, Latest>; now: number; projectKeys: readonly string[] }): unknown {
  return notImplemented("g11");
}
