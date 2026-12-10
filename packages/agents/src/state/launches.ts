import type { Db } from "@kedalion/core";
import type { LaunchRow } from "../types";

export interface LaunchStore {
  insert(row: Omit<LaunchRow, "endedAt" | "endReason" | "pid"> & { pid?: number | null }): void;
  bind(id: string, b: { claudeSessionId: string; pid: number }): void;
  /** Keeps the first end of a launch; the binding (pid) is dropped. */
  end(id: string, reason: string, at: number): void;
  get(id: string): LaunchRow | undefined;
  list(): LaunchRow[];
  /** Deletes launches ended before `now - olderThanMs`; returns the count. */
  purge(olderThanMs: number, now: number): number;
  /** New session id of a launch. Default = crash relaunch: ended_at, end_reason and pid are cleared (pid is set again at binding); `keepPid` = adoption of a live launch. */
  replaceSession(id: string, newSessionId: string, opts?: { keepPid?: boolean }): void;
}

interface Row {
  id: string;
  account: string;
  claude_session_id: string | null;
  cwd: string;
  started_at: number;
  ended_at: number | null;
  end_reason: string | null;
  pid: number | null;
}

function toRow(r: Row): LaunchRow {
  return {
    id: r.id,
    account: r.account,
    claudeSessionId: r.claude_session_id ?? "",
    cwd: r.cwd,
    pid: r.pid,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    endReason: r.end_reason,
  };
}

export function createLaunchStore(db: Db): LaunchStore {
  const get = (id: string): LaunchRow | undefined => {
    const r = db.get<Row>("select * from launch where id = ?", [id]);
    return r ? toRow(r) : undefined;
  };
  return {
    insert(row) {
      db.run("insert or replace into launch (id, account, claude_session_id, cwd, started_at, pid) values (?, ?, ?, ?, ?, ?)", [
        row.id,
        row.account,
        row.claudeSessionId === "" ? null : row.claudeSessionId,
        row.cwd,
        row.startedAt,
        row.pid ?? null,
      ]);
    },
    bind(id, b) {
      db.run("update launch set claude_session_id = ?, pid = ? where id = ?", [b.claudeSessionId, b.pid, id]);
    },
    end(id, reason, at) {
      db.run("update launch set ended_at = ?, end_reason = ?, pid = null where id = ? and ended_at is null", [at, reason, id]);
    },
    get,
    list() {
      return db.all<Row>("select * from launch order by started_at, id").map(toRow);
    },
    purge(olderThanMs, now) {
      return db.run("delete from launch where ended_at is not null and ended_at < ?", [now - olderThanMs]).changes;
    },
    replaceSession(id, newSessionId, opts) {
      if (opts?.keepPid) db.run("update launch set claude_session_id = ? where id = ?", [newSessionId, id]);
      else db.run("update launch set claude_session_id = ?, ended_at = null, end_reason = null, pid = null where id = ?", [newSessionId, id]);
    },
  };
}
