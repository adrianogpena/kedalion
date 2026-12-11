// Live limits poll (agents.md § Usage, pricing, limits L149, L153): keeps the 5h / 7d limits current while only agents run.
// Port of the old view-agents/src/server/live-limits.ts. The Worker is the only writer of usage_limit_sample: samples go to it as `limitSample`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renameWithRetry } from "@kedalion/platform/rename-retry";
import type { MainToWorker } from "../types";
import type { Timers } from "../runtime/timers";

export const LIVE_LIMITS_URL = "https://api.anthropic.com/api/oauth/usage";
/** The endpoint allows about one call a minute per token, so never poll faster than the floor. */
export const LIVE_LIMITS_MS = 75_000;
export const LIVE_LIMITS_MIN_MS = 60_000;
export const LIVE_LIMITS_BACKOFF_MS = 90_000;
export const LIVE_SESSION_ID = "_live";
const FETCH_TIMEOUT_MS = 15_000;

export interface LiveWindow {
  used_percentage: number;
  resets_at?: number;
}
export interface LiveWindows {
  five_hour?: LiveWindow;
  seven_day?: LiveWindow;
}
type Raw = { limits?: Array<{ kind?: string; percent?: number; resets_at?: string }>; [k: string]: unknown };
type LimitSampleMsg = Extract<MainToWorker, { type: "limitSample" }>;

export interface LiveLimitsAccount {
  id: string;
  dir: string;
  email?: string | null;
}

export interface LiveLimitsDeps {
  accounts: () => LiveLimitsAccount[];
  /** `<home>/agents/usage`; `_live.json` goes to `<usageDir>/<account>/`. */
  usageDir: () => string;
  post: (msg: LimitSampleMsg) => void;
  fetch?: typeof fetch;
  now?: () => number;
  timers?: Timers;
  intervalMs?: number;
  log?: (message: string) => void;
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");
const secs = (iso: unknown): number | undefined => {
  const t = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
};

/** The 5h and 7d windows of the usage endpoint's answer (current `limits` shape, else the legacy keys); the highest weekly window wins. */
export function windowsOf(raw: Raw): LiveWindows {
  const out: LiveWindows = {};
  const put = (key: "five_hour" | "seven_day", pct: unknown, resets: unknown) => {
    if (typeof pct !== "number" || !Number.isFinite(pct)) return;
    if (!out[key] || pct > out[key]!.used_percentage) out[key] = { used_percentage: pct, resets_at: secs(resets) };
  };
  if (Array.isArray(raw.limits) && raw.limits.length > 0) {
    for (const l of raw.limits) put(l.kind === "session" ? "five_hour" : "seven_day", l.percent, l.resets_at);
  } else {
    const legacy = (k: string) => raw[k] as { utilization?: number; resets_at?: string } | undefined;
    put("five_hour", legacy("five_hour")?.utilization, legacy("five_hour")?.resets_at);
    put("seven_day", legacy("seven_day")?.utilization, legacy("seven_day")?.resets_at);
  }
  return out;
}

function tokenOf(dir: string, now: number): string | undefined {
  try {
    const oauth = JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8"))?.claudeAiOauth;
    if (!oauth?.accessToken || (oauth.expiresAt ?? 0) < now) return undefined;
    return oauth.accessToken;
  } catch {
    return undefined;
  }
}

/** Writes `file` through a temp file and a rename that retries while Windows holds the target. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  await renameWithRetry(tmp, file, { timeoutMs: 2000 });
}

/**
 * Polls `/api/oauth/usage` for each account every 75 s (never under 60 s), writes `<usageDir>/<account>/_live.json` in the
 * statusLine record shape and posts a `limitSample` to the Worker. A failed call (HTTP error such as 429, timeout) pauses
 * that account for 90 s. Never throws.
 */
export function createLiveLimits(deps: LiveLimitsDeps) {
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const interval = Math.max(LIVE_LIMITS_MIN_MS, deps.intervalMs ?? LIVE_LIMITS_MS);
  const retryAt = new Map<string, number>();
  let handle: unknown;
  let running = false;
  let stopped = false;
  let started = false;

  async function poll(): Promise<number> {
    if (running) return 0;
    running = true;
    let written = 0;
    try {
      for (const acc of deps.accounts()) {
        if (stopped) break;
        if ((retryAt.get(acc.id) ?? 0) > now()) continue;
        const token = tokenOf(acc.dir, now());
        if (!token) continue;
        try {
          const res = await fetchImpl(LIVE_LIMITS_URL, {
            headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!res.ok) throw new Error(String(res.status));
          const rate = windowsOf((await res.json()) as Raw);
          if (!rate.five_hour && !rate.seven_day) continue;
          const ts = now();
          const dir = join(deps.usageDir(), safeName(acc.id));
          mkdirSync(dir, { recursive: true });
          await writeJsonAtomic(join(dir, `${LIVE_SESSION_ID}.json`), {
            sessionId: LIVE_SESSION_ID,
            updatedAt: ts,
            ...(acc.email ? { email: acc.email } : {}),
            rate_limits: rate,
          });
          const samples: LimitSampleMsg["samples"] = [];
          if (rate.five_hour) samples.push({ window: "5h", percent: rate.five_hour.used_percentage, resetsAt: rate.five_hour.resets_at ?? null });
          if (rate.seven_day) samples.push({ window: "7d", percent: rate.seven_day.used_percentage, resetsAt: rate.seven_day.resets_at ?? null });
          deps.post({ type: "limitSample", account: acc.id, ts, samples, email: acc.email ?? null });
          written++;
        } catch (e) {
          retryAt.set(acc.id, now() + LIVE_LIMITS_BACKOFF_MS);
          deps.log?.(`live limits ${acc.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      running = false;
    }
    return written;
  }

  return {
    poll,
    start(): void {
      const timers = deps.timers;
      if (started || !timers) return;
      started = true;
      stopped = false;
      void poll();
      handle = timers.setInterval(() => void poll(), interval);
    },
    stop(): void {
      stopped = true;
      started = false;
      if (handle !== undefined) deps.timers?.clearInterval(handle);
      handle = undefined;
    },
  };
}
