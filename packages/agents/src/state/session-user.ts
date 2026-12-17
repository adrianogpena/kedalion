import type { Db } from "@kedalion/core";
import { AppError } from "@kedalion/contract";
import type { AgentStatus, SessionSnapshot, SessionUserRow } from "../types";

export interface SessionUserStore {
  get(id: string): SessionUserRow | undefined;
  patch(p: { id: string; pinned?: "cycle"; name?: string | null; archived?: boolean }): SessionUserRow;
  /** `null` deletes the seen mark. */
  setSeen(id: string, at: number | null): void;
  stampDone(id: string, at: number): void;
  stampError(id: string, at: number): void;
  /** `which` defaults to both stamps. */
  clearStamps(id: string, which?: "done" | "error" | "both"): void;
  dropMarks(oldId: string): void;
  snapshot(id: string, s: SessionSnapshot): void;
  /** Archives stopped sessions untouched for a week, never the newest unarchived session of a project. */
  autoArchive(rows: { id: string; status: AgentStatus; updatedAt: number; project?: string | null; archived?: boolean }[], now: number): string[];
  pruneMarks(existingIds: ReadonlySet<string>): number;
}

interface Row {
  session_id: string;
  archived: number | null;
  seen: number | null;
  pinned: string | null;
  name: string | null;
  title: string | null;
  first_prompt: string | null;
  project: string | null;
  cwd: string | null;
  snapshot_at: number | null;
  done_at: number | null;
  error_at: number | null;
}

const ID = /^[\w][\w.-]*$/;
const WEEK_MS = 7 * 24 * 3600 * 1000;

export function isUserSessionId(id: string): boolean {
  return ID.test(id) && !id.includes("..");
}

function checkId(id: string): void {
  if (!isUserSessionId(id)) throw new AppError("invalid", "badRequest", `Invalid session id: ${id}`);
}

export function nextPin(p: "top" | "bottom" | null): "top" | "bottom" | null {
  return p === null ? "top" : p === "top" ? "bottom" : null;
}

function toRow(r: Row): SessionUserRow {
  return {
    id: r.session_id,
    pinned: r.pinned === "top" || r.pinned === "bottom" ? r.pinned : null,
    name: r.name,
    archived: r.archived,
    seen: r.seen,
    doneAt: r.done_at,
    errorAt: r.error_at,
    snapshot: r.snapshot_at === null ? null : { title: r.title, firstPrompt: r.first_prompt, project: r.project, cwd: r.cwd },
  };
}

export function createSessionUserStore(db: Db): SessionUserStore {
  const ensure = (id: string): void => {
    db.run("insert or ignore into session_user (session_id) values (?)", [id]);
  };
  const get = (id: string): SessionUserRow | undefined => {
    const r = db.get<Row>("select * from session_user where session_id = ?", [id]);
    return r ? toRow(r) : undefined;
  };
  const set = (id: string, column: "seen" | "done_at" | "error_at", value: number | null): void => {
    ensure(id);
    db.run(`update session_user set ${column} = ? where session_id = ?`, [value, id]);
  };
  return {
    get,
    patch(p) {
      checkId(p.id);
      ensure(p.id);
      const cur = get(p.id)!;
      if (p.pinned === "cycle") db.run("update session_user set pinned = ? where session_id = ?", [nextPin(cur.pinned), p.id]);
      if (p.name !== undefined) {
        const name = p.name === null ? "" : p.name.trim().slice(0, 200);
        db.run("update session_user set name = ? where session_id = ?", [name === "" ? null : name, p.id]);
      }
      if (p.archived !== undefined) db.run("update session_user set archived = ? where session_id = ?", [p.archived ? 1 : 0, p.id]);
      return get(p.id)!;
    },
    setSeen: (id, at) => set(id, "seen", at),
    stampDone: (id, at) => set(id, "done_at", at),
    stampError: (id, at) => set(id, "error_at", at),
    clearStamps(id, which = "both") {
      if (which !== "error") db.run("update session_user set done_at = null where session_id = ?", [id]);
      if (which !== "done") db.run("update session_user set error_at = null where session_id = ?", [id]);
    },
    dropMarks(oldId) {
      db.run("update session_user set seen = null, done_at = null, error_at = null where session_id = ?", [oldId]);
    },
    snapshot(id, s) {
      ensure(id);
      db.run("update session_user set title = ?, first_prompt = ?, project = ?, cwd = ?, snapshot_at = ? where session_id = ?", [
        s.title,
        s.firstPrompt,
        s.project,
        s.cwd,
        Date.now(),
        id,
      ]);
    },
    autoArchive(rows, now) {
      const out: string[] = [];
      const last = new Map<string, { id: string; updatedAt: number }>();
      for (const r of rows) {
        if (!r.project || r.archived) continue;
        const cur = last.get(r.project);
        if (!cur || r.updatedAt > cur.updatedAt) last.set(r.project, r);
      }
      const protectedIds = new Set([...last.values()].map((r) => r.id));
      for (const r of rows) {
        if (r.archived || r.status !== "stopped" || r.updatedAt >= now - WEEK_MS || protectedIds.has(r.id)) continue;
        const cur = db.get<{ archived: number | null }>("select archived from session_user where session_id = ?", [r.id]);
        if (cur && cur.archived !== null) continue;
        ensure(r.id);
        db.run("update session_user set archived = 1 where session_id = ? and archived is null", [r.id]);
        out.push(r.id);
      }
      return out;
    },
    pruneMarks(existingIds) {
      const rows = db.all<{ session_id: string }>(
        "select session_id from session_user where snapshot_at is null and (seen is not null or done_at is not null or error_at is not null)",
      );
      let n = 0;
      for (const r of rows) {
        if (existingIds.has(r.session_id)) continue;
        db.run("update session_user set seen = null, done_at = null, error_at = null where session_id = ?", [r.session_id]);
        n++;
      }
      return n;
    },
  };
}
