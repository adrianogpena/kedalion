import { readFileSync } from "node:fs";
import type { Db } from "@kedalion/core";

export interface LedgerRecord {
  msgId: string;
  ts: number;
  project: string | null;
  model: string | null;
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

export function normalisePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** Local date `YYYY-MM-DD` of an epoch ms. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Ledger records of one transcript file's text: every assistant entry with usage, a string model and a parseable timestamp;
 * a repeated message id keeps its last usage; entries without an id are each kept (key `<file>#<n>`).
 */
export function ledgerRecordsOf(file: string, fallbackProject: string, text?: string): LedgerRecord[] {
  const body = text ?? readFileSync(file, "utf8");
  const byId = new Map<string, LedgerRecord>();
  let cwd = "";
  let n = 0;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || typeof e !== "object") continue;
    if (!cwd && typeof e.cwd === "string" && e.cwd) cwd = e.cwd;
    if (e.type !== "assistant") continue;
    const u = e.message?.usage;
    const model = e.message?.model;
    const ts = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (!u || typeof u !== "object" || typeof model !== "string" || !Number.isFinite(ts)) continue;
    const cacheTotal = num(u.cache_creation_input_tokens);
    const w1h = num(u.cache_creation?.ephemeral_1h_input_tokens);
    const w5m = u.cache_creation && typeof u.cache_creation === "object" && u.cache_creation.ephemeral_5m_input_tokens !== undefined ? num(u.cache_creation.ephemeral_5m_input_tokens) : Math.max(0, cacheTotal - w1h);
    const id = typeof e.message?.id === "string" && e.message.id ? e.message.id : `${file}#${n++}`;
    byId.set(id, { msgId: id, ts, project: null, model, input: num(u.input_tokens), output: num(u.output_tokens), cacheWrite5m: w5m, cacheWrite1h: w1h, cacheRead: num(u.cache_read_input_tokens) });
  }
  const project = normalisePath(cwd || fallbackProject);
  return [...byId.values()].map((r) => ({ ...r, project }));
}

interface MessageRow {
  session: string;
  ts: number | null;
  project: string | null;
  model: string | null;
  input: number;
  output: number;
  cache_write_5m: number;
  cache_write_1h: number;
  cache_read: number;
}

/**
 * Ledger upsert for one file's messages. A message of the same session replaces its row (the day total moves by the delta),
 * one first seen in another session is ignored. `usage_day` is booked at the local day of the message time (`now` when it has none). Runs inside the caller's transaction.
 */
export function writeLedger(db: Db, _file: string, sessionId: string, account: string, records: LedgerRecord[], now: number): void {
  const addDay = (day: string, project: string | null, model: string | null, sign: 1 | -1, r: { input: number; output: number; w5: number; w1: number; read: number }) => {
    db.run(
      `INSERT INTO usage_day (account, day, project, model, input, output, cache_write_5m, cache_write_1h, cache_read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account, day, project, model) DO UPDATE SET input = input + excluded.input, output = output + excluded.output,
         cache_write_5m = cache_write_5m + excluded.cache_write_5m, cache_write_1h = cache_write_1h + excluded.cache_write_1h, cache_read = cache_read + excluded.cache_read`,
      [account, day, project ?? "", model ?? "", sign * r.input, sign * r.output, sign * r.w5, sign * r.w1, sign * r.read],
    );
  };
  for (const r of records) {
    const old = db.get<MessageRow>("SELECT session, ts, project, model, input, output, cache_write_5m, cache_write_1h, cache_read FROM usage_message WHERE account = ? AND msg_id = ?", [account, r.msgId]);
    if (old && old.session !== sessionId) continue;
    const day = localDay(Number.isFinite(r.ts) && r.ts > 0 ? r.ts : now);
    const oldDay = old?.ts && old.ts > 0 ? localDay(old.ts) : day;
    const next = { input: r.input, output: r.output, w5: r.cacheWrite5m, w1: r.cacheWrite1h, read: r.cacheRead };
    if (old) {
      if (old.project === r.project && old.model === r.model) {
        addDay(day, r.project, r.model, 1, { input: next.input - old.input, output: next.output - old.output, w5: next.w5 - old.cache_write_5m, w1: next.w1 - old.cache_write_1h, read: next.read - old.cache_read });
      } else {
        addDay(oldDay, old.project, old.model, -1, { input: old.input, output: old.output, w5: old.cache_write_5m, w1: old.cache_write_1h, read: old.cache_read });
        addDay(day, r.project, r.model, 1, next);
      }
    } else addDay(day, r.project, r.model, 1, next);
    db.run(
      `INSERT INTO usage_message (account, session, msg_id, ts, project, model, input, output, cache_write_5m, cache_write_1h, cache_read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account, msg_id) DO UPDATE SET ts = excluded.ts, project = excluded.project, model = excluded.model, input = excluded.input, output = excluded.output,
         cache_write_5m = excluded.cache_write_5m, cache_write_1h = excluded.cache_write_1h, cache_read = excluded.cache_read`,
      [account, sessionId, r.msgId, r.ts, r.project, r.model, r.input, r.output, r.cacheWrite5m, r.cacheWrite1h, r.cacheRead],
    );
  }
}
