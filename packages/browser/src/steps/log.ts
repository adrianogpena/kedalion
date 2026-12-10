import type { Db } from "@kedalion/core";

export const STEP_CAP = 500;
export const SUMMARY_CAP = 120;

export interface StepLog {
  /** `result` is the JSON of `{ok, ms, text, requests, consoleErrors}`; the log adds `n` (the caller's step counter). */
  record(row: { toolCallId: string; caller: string; tool: string; args: unknown; result: string; at: number }): void;
  /** Oldest first; the newest `limit` rows; `since` = only rows with an id above it. */
  list(caller: string, opts?: { since?: number; limit?: number }): { id: number; tool: string; args: string; result: string; at: number }[];
  /** Deletes rows whose caller is not in `keep` (restore) or all rows (clean quit). */
  prune(keep?: (caller: string) => boolean): number;
  /** Deletes every row of one caller (browser_steps clear, launch ended); returns the count. */
  clear(caller: string): number;
  /** Highest step number of the caller (0 when none). */
  lastN(caller: string): number;
}

export interface Step {
  n: number;
  tool: string;
  args: string;
  ok: boolean;
  ms: number;
  at: number;
  text: string;
  requests: string[];
  consoleErrors: number;
}

export interface StepResult {
  n: number;
  ok: boolean;
  ms: number;
  text: string;
  requests: string[];
  consoleErrors: number;
}

export function oneLine(s: string, cap: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > cap ? `${t.slice(0, cap - 3)}...` : t;
}

export function stepOf(row: { tool: string; args: string; result: string; at: number }): Step {
  let r: Partial<StepResult> = {};
  try {
    r = JSON.parse(row.result) as Partial<StepResult>;
  } catch {
    r = { text: row.result };
  }
  return {
    n: typeof r.n === "number" ? r.n : 0,
    tool: row.tool,
    args: row.args,
    ok: r.ok !== false,
    ms: typeof r.ms === "number" ? r.ms : 0,
    at: row.at,
    text: typeof r.text === "string" ? r.text : "",
    requests: Array.isArray(r.requests) ? r.requests.map(String) : [],
    consoleErrors: typeof r.consoleErrors === "number" ? r.consoleErrors : 0,
  };
}

export function createStepLog(db: Db): StepLog {
  const counters = new Map<string, number>();
  interface Row {
    id: number;
    tool: string;
    args: string;
    result: string;
    at: number;
  }

  const lastN = (caller: string): number => {
    const known = counters.get(caller);
    if (known !== undefined) return known;
    const last = db.get<{ result: string }>("select result from browser_step where caller = ? order by id desc limit 1", [caller]);
    const n = last ? stepOf({ tool: "", args: "", result: last.result, at: 0 }).n : 0;
    counters.set(caller, n);
    return n;
  };

  return {
    record(row) {
      const n = lastN(row.caller) + 1;
      counters.set(row.caller, n);
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(row.result) as Record<string, unknown>;
      } catch {
        body = { ok: true, ms: 0, text: row.result, requests: [], consoleErrors: 0 };
      }
      const result = JSON.stringify({ ...body, n });
      const args = typeof row.args === "string" ? row.args : JSON.stringify(row.args ?? "");
      db.run("insert into browser_step (tool_call_id, caller, tool, args, result, at) values (?, ?, ?, ?, ?, ?)", [
        row.toolCallId,
        row.caller,
        row.tool,
        args,
        result,
        row.at,
      ]);
      db.run(
        "delete from browser_step where caller = ? and id not in (select id from browser_step where caller = ? order by id desc limit ?)",
        [row.caller, row.caller, STEP_CAP],
      );
    },
    list(caller, opts = {}) {
      const since = opts.since ?? 0;
      const limit = Math.max(1, Math.trunc(opts.limit ?? STEP_CAP));
      const rows = db.all<Row>(
        "select id, tool, args, result, at from browser_step where caller = ? and id > ? order by id desc limit ?",
        [caller, since, limit],
      );
      return rows.reverse();
    },
    prune(keep) {
      if (!keep) {
        const n = db.run("delete from browser_step").changes;
        counters.clear();
        return n;
      }
      let n = 0;
      for (const { caller } of db.all<{ caller: string }>("select distinct caller from browser_step")) {
        if (keep(caller)) continue;
        n += db.run("delete from browser_step where caller = ?", [caller]).changes;
        counters.delete(caller);
      }
      return n;
    },
    clear(caller) {
      const n = db.run("delete from browser_step where caller = ?", [caller]).changes;
      return n;
    },
    lastN,
  };
}
