import type { Db } from "@kedalion/core";
import type { UsageSnapshot, UsageToast } from "../types";

export type LimitWindow = "5h" | "7d";

export interface RateLimit {
  percent: number;
  /** Epoch ms, null when the sample had none. */
  resetsAt: number | null;
}

export interface AccountLimits {
  fiveHour?: RateLimit;
  sevenDay?: RateLimit;
}

interface Sample {
  ts: number;
  percent: number;
  resetsAt: number | null;
}

interface SampleRow {
  ts: number;
  percent: number | null;
  resets_at: number | null;
  email: string | null;
}

const WINDOWS: { window: LimitWindow; key: "fiveHour" | "sevenDay" }[] = [
  { window: "5h", key: "fiveHour" },
  { window: "7d", key: "sevenDay" },
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Valid samples of an account window, freshest first (foreign-email samples skipped, percent clamped, resets_at in ms). */
function samples(db: Db, account: string, window: LimitWindow, email: string | null): Sample[] {
  const rows = db.all<SampleRow>(
    "SELECT ts, percent, resets_at, email FROM usage_limit_sample WHERE account = ? AND window = ? ORDER BY ts DESC LIMIT 200",
    [account, window],
  );
  const mine = email?.toLowerCase() ?? null;
  const out: Sample[] = [];
  for (const r of rows) {
    if (typeof r.percent !== "number" || !Number.isFinite(r.percent)) continue;
    if (r.email && mine && r.email.toLowerCase() !== mine) continue;
    const resetsAt = r.resets_at == null ? null : r.resets_at < 1e12 ? r.resets_at * 1000 : r.resets_at;
    out.push({ ts: r.ts, percent: Math.min(100, Math.max(0, r.percent)), resetsAt });
  }
  return out;
}

/** Freshest live sample per window of each account; an account with neither window is left out. */
export function rateLimits(db: Db, snap: UsageSnapshot, now: number): Record<string, AccountLimits> {
  const out: Record<string, AccountLimits> = {};
  for (const acc of snap.accounts) {
    if (snap.planKinds[acc.id] === "budget") continue;
    const limits: AccountLimits = {};
    for (const { window, key } of WINDOWS) {
      const s = samples(db, acc.id, window, acc.email)[0];
      if (!s || (s.resetsAt !== null && s.resetsAt <= now)) continue;
      limits[key] = { percent: s.percent, resetsAt: s.resetsAt };
    }
    if (limits.fiveHour || limits.sevenDay) out[acc.id] = limits;
  }
  return out;
}

/** `14:30`, or `Fri 14:30` when the reset is not today. */
export function resetText(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toDateString() === new Date(now).toDateString() ? time : `${DAYS[at.getDay()]} ${time}`;
}

/**
 * Toasts for windows that crossed to >= crit since the previous sample of the same reset window. One per reset window
 * (`limit_fired`); a first observation only records.
 */
export function checkLimits(db: Db, snap: UsageSnapshot, now: number): UsageToast[] {
  const toasts: UsageToast[] = [];
  for (const acc of snap.accounts) {
    if (snap.planKinds[acc.id] === "budget") continue;
    for (const { window, key } of WINDOWS) {
      const crit = snap.thresholds[key === "fiveHour" ? "fiveHour" : "sevenDay"].crit;
      const list = samples(db, acc.id, window, acc.email);
      const latest = list[0];
      if (!latest || (latest.resetsAt !== null && latest.resetsAt <= now)) continue;
      if (latest.percent < crit) continue;
      const resets = latest.resetsAt ?? 0;
      const fired = db.run("INSERT OR IGNORE INTO limit_fired (account, window, resets_at) VALUES (?, ?, ?)", [acc.id, window, resets]);
      if (fired.changes === 0) continue;
      const prev = list.slice(1).find((s) => s.resetsAt === latest.resetsAt);
      if (!prev || prev.percent >= crit) continue;
      const who = acc.email ?? acc.label;
      const reset = latest.resetsAt !== null ? `Resets at ${resetText(latest.resetsAt, now)}` : "";
      toasts.push({ title: `${window} limit at ${Math.round(latest.percent)}%`, body: [who, reset].filter(Boolean).join(" · "), kind: "limit" });
    }
  }
  return toasts;
}
