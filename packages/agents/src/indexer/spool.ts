import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core";
import type { Latest } from "../types";
import { MODEL_WINDOW_DDL } from "../state/migration";

export interface SpoolResult {
  latest: Latest[];
  launchMaps: { launchId: string; sessionId: string; account: string }[];
}

export const SPOOL_FILE = "spool.jsonl";
export const SPOOL_MAX_BYTES = 5 * 1024 * 1024;

export const spoolDir = (home: string): string => join(home, "statusline", "spool");

/** First context reading > 0 per (account, session), kept for the life of the Worker. */
const startupPercent = new Map<string, number>();

interface Rec {
  account: string;
  sid: string;
  launchId: string;
  ts: number;
  seq: string;
  model: string | null;
  effort: string | null;
  version: string | null;
  context: number | null;
  modelId: string | null;
  window: number | null;
  limits: { window: "5h" | "7d"; percent: number; resetsAt: number | null }[];
  email: string | null;
}

/** Inserts one sample per window unless the freshest stored row of that window has the same percent and reset; returns the rows inserted. */
export function recordLimitSample(db: Db, account: string, ts: number, limits: Rec["limits"], email: string | null): number {
  let inserted = 0;
  for (const l of limits) {
    const last = db.get<{ percent: number; resets_at: number | null }>(
      "SELECT percent, resets_at FROM usage_limit_sample WHERE account = ? AND window = ? ORDER BY ts DESC LIMIT 1",
      [account, l.window],
    );
    if (last && last.percent === l.percent && last.resets_at === l.resetsAt) continue;
    db.run("INSERT OR IGNORE INTO usage_limit_sample (account, ts, window, percent, resets_at, email) VALUES (?, ?, ?, ?, ?, ?)", [account, ts, l.window, l.percent, l.resetsAt, email]);
    inserted++;
  }
  return inserted;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function parseRecord(line: string): Rec | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(o)) return null;
  const account = str(o.account);
  const sid = str(o.claude_session_id);
  if (!account || !sid || !isNum(o.ts)) return null;
  const m = o.model;
  const model = typeof m === "string" ? str(m) : isObj(m) ? (str(m.display_name) ?? str(m.id)) : null;
  const cw = o.context_window;
  const limits: Rec["limits"] = [];
  if (isObj(o.rate_limits)) {
    for (const [key, window] of [["five_hour", "5h"], ["seven_day", "7d"]] as const) {
      const w = o.rate_limits[key];
      if (isObj(w) && isNum(w.used_percentage)) limits.push({ window, percent: w.used_percentage, resetsAt: isNum(w.resets_at) ? w.resets_at : null });
    }
  }
  return {
    account,
    sid,
    launchId: str(o.launch_id) ?? "",
    ts: o.ts,
    seq: typeof o.seq === "string" || typeof o.seq === "number" ? String(o.seq) : "",
    model,
    effort: str(o.effort),
    version: str(o.version),
    context: isObj(cw) && isNum(cw.used_percentage) ? cw.used_percentage : null,
    modelId: isObj(m) ? str(m.id) : null,
    window: isObj(cw) && isNum(cw.context_window_size) && cw.context_window_size > 0 ? Math.round(cw.context_window_size) : null,
    limits,
    email: str(o.email),
  };
}

function ingestFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => /^spool-\d+.*\.ingesting$/.test(n))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Renames `spool.jsonl` to `spool-<unixms>.ingesting`, ingests it and every leftover `.ingesting` file, deletes each after its rows are written.
 * Idempotent: a record is keyed (claude_session_id, ts, seq); limit samples are keyed (account, ts, window) and written only when the reading changed.
 */
export function ingestSpool(db: Db, home: string, now: number): SpoolResult {
  const dir = spoolDir(home);
  const result: SpoolResult = { latest: [], launchMaps: [] };
  if (!existsSync(dir)) return result;

  const live = join(dir, SPOOL_FILE);
  if (existsSync(live)) {
    let stamp = now;
    while (existsSync(join(dir, `spool-${stamp}.ingesting`))) stamp++;
    try {
      renameSync(live, join(dir, `spool-${stamp}.ingesting`));
    } catch {
      // the wrapper holds it open: next time
    }
  }

  const seen = new Set<string>();
  const records: Rec[] = [];
  const files = ingestFiles(dir);
  for (const name of files) {
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const r = parseRecord(line);
      if (!r) continue;
      const key = `${r.sid}\0${r.ts}\0${r.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(r);
    }
  }
  records.sort((a, b) => a.ts - b.ts);

  if (records.length) {
    db.transaction(() => {
      for (const r of records) {
        recordLimitSample(db, r.account, r.ts, r.limits, r.email);
      }
    });
  }

  if (records.some((r) => r.modelId && r.window)) db.exec(MODEL_WINDOW_DDL);
  for (const r of records) {
    if (r.modelId && r.window) {
      db.run(
        "INSERT INTO model_window (model, size, ts) VALUES (?, ?, ?) ON CONFLICT(model) DO UPDATE SET size = excluded.size, ts = excluded.ts WHERE excluded.ts >= model_window.ts",
        [r.modelId, r.window, r.ts],
      );
    }
  }

  const latest = new Map<string, Latest>();
  const maps = new Map<string, { launchId: string; sessionId: string; account: string }>();
  for (const r of records) {
    const key = `${r.account}\0${r.sid}`;
    if (r.context !== null && r.context > 0 && !startupPercent.has(key)) startupPercent.set(key, r.context);
    latest.set(key, {
      account: r.account,
      claudeSessionId: r.sid,
      model: r.model,
      effort: r.effort,
      version: r.version,
      contextPercent: r.context,
      contextWindow: r.window,
      startupContextPercent: startupPercent.get(key) ?? null,
      ts: r.ts,
    });
    if (r.launchId) maps.set(r.launchId, { launchId: r.launchId, sessionId: r.sid, account: r.account });
  }
  result.latest = [...latest.values()];
  result.launchMaps = [...maps.values()];

  for (const name of files) {
    try {
      unlinkSync(join(dir, name));
    } catch {
      // gone already
    }
  }
  return result;
}
