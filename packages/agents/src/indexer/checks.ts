import type { Db } from "@kedalion/core";
import type { UsageSnapshot, UsageToast } from "../types";
import { checkBudgets } from "../usage/budgets";
import { checkLimits } from "../usage/limits";

/** Limit and budget toasts of the stored settings snapshot, after an ingest or a snapshot change. */
export function runChecks(db: Db, snap: UsageSnapshot, now: number): UsageToast[] {
  return [...checkLimits(db, snap, now), ...checkBudgets(db, snap, now)];
}
