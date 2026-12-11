import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const URL = 'https://api.anthropic.com/api/oauth/usage';
// The endpoint allows about one call a minute per token (measured 2026-12-11: a second call within ~60 s is a 429), so poll slower than that.
export const LIVE_LIMITS_MS = 75_000;
export const LIVE_LIMITS_BACKOFF_MS = 90_000;
export const LIVE_SESSION_ID = '_live';

type Win = { used_percentage: number; resets_at?: number };
type Raw = { limits?: Array<{ kind?: string; percent?: number; resets_at?: string }>; [k: string]: unknown };

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');
const secs = (iso: unknown): number | undefined => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
};

/** The 5h and 7d windows of the usage endpoint's answer (current `limits` shape, else the legacy keys); the highest weekly window wins. */
export function windowsOf(raw: Raw): { five_hour?: Win; seven_day?: Win } {
  const out: { five_hour?: Win; seven_day?: Win } = {};
  const put = (key: 'five_hour' | 'seven_day', pct: unknown, resets: unknown) => {
    if (typeof pct !== 'number' || !Number.isFinite(pct)) return;
    if (!out[key] || pct > out[key]!.used_percentage) out[key] = { used_percentage: pct, resets_at: secs(resets) };
  };
  if (Array.isArray(raw.limits) && raw.limits.length > 0) {
    for (const l of raw.limits) put(l.kind === 'session' ? 'five_hour' : 'seven_day', l.percent, l.resets_at);
  } else {
    const legacy = (k: string) => raw[k] as { utilization?: number; resets_at?: string } | undefined;
    put('five_hour', legacy('five_hour')?.utilization, legacy('five_hour')?.resets_at);
    put('seven_day', legacy('seven_day')?.utilization, legacy('seven_day')?.resets_at);
  }
  return out;
}

function tokenOf(dir: string): string | undefined {
  try {
    const oauth = JSON.parse(readFileSync(join(dir, '.credentials.json'), 'utf8'))?.claudeAiOauth;
    if (!oauth?.accessToken || (oauth.expiresAt ?? 0) < Date.now()) return undefined;
    return oauth.accessToken;
  } catch {
    return undefined;
  }
}

/**
 * Keeps each account's 5h / 7d limits live while only agents or workflows run: Claude Code hands the statusLine
 * `rate_limits` only after a main-session turn, so the value freezes. This asks the usage endpoint instead and
 * writes `<usageDir>/<account>/_live.json` in the statusLine record shape, so the reader picks it when it is the
 * freshest. Never throws; an account whose read fails waits 90 s (rate limit or expired token).
 */
export function createLiveLimits(usageDir: () => string | undefined, fetchImpl: typeof fetch = fetch, now: () => number = Date.now) {
  const retryAt = new Map<string, number>();
  return {
    async poll(accounts: Array<{ id: string; dir: string; email?: string }>): Promise<number> {
      const root = usageDir();
      if (!root) return 0;
      let written = 0;
      for (const acc of accounts) {
        if ((retryAt.get(acc.id) ?? 0) > now()) continue;
        const token = tokenOf(acc.dir);
        if (!token) continue;
        try {
          const res = await fetchImpl(URL, { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(15_000) });
          if (!res.ok) throw new Error(String(res.status));
          const rate_limits = windowsOf((await res.json()) as Raw);
          if (!rate_limits.five_hour && !rate_limits.seven_day) continue;
          const dir = join(root, safeName(acc.id));
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${LIVE_SESSION_ID}.json`);
          writeFileSync(`${file}.tmp`, JSON.stringify({ sessionId: LIVE_SESSION_ID, updatedAt: now(), ...(acc.email ? { email: acc.email } : {}), rate_limits }));
          renameSync(`${file}.tmp`, file);
          written++;
        } catch {
          retryAt.set(acc.id, now() + LIVE_LIMITS_BACKOFF_MS);
        }
      }
      return written;
    },
  };
}
