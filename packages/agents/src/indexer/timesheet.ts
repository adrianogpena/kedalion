import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core";
import { listTranscripts } from "../transcript/discovery";
import { CHUNK_FILES } from "./scan";

const TICKET_MAX = 200;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function dayBounds(minute: number): [number, number] {
  const d = new Date(minute * 60000);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 60000;
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() / 60000;
  return [start, end];
}

/**
 * Writes the `timesheet_slot` rows of one file: one row per active minute, ticket = latest `gitBranch` of a Claude file (or `ticket` for
 * Copilot), cut at 200 chars. Rows of the file are replaced per local day found in it; `import` rows are never touched.
 * Runs inside the caller's transaction. Returns the number of rows written.
 */
export function writeTimesheetSlots(db: Db, file: string, source: "claude" | "copilot", sessionPath: string, lines: readonly string[], ticket = ""): number {
  const minutes = new Map<number, string>();
  let branch = "";
  for (const line of lines) {
    if (!line) continue;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObj(o)) continue;
    if (source === "claude" && typeof o.gitBranch === "string" && o.gitBranch) branch = o.gitBranch;
    if (typeof o.timestamp !== "string") continue;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) continue;
    minutes.set(Math.floor(ts / 60000), (source === "claude" ? branch : ticket).slice(0, TICKET_MAX));
  }
  if (!minutes.size) return 0;
  const days = new Map<number, number>();
  for (const m of minutes.keys()) {
    const [start, end] = dayBounds(m);
    days.set(start, end);
  }
  for (const [start, end] of days) db.run("DELETE FROM timesheet_slot WHERE file = ? AND source = ? AND ts_minute >= ? AND ts_minute < ?", [file, source, start, end]);
  for (const [m, t] of minutes) {
    db.run("INSERT OR REPLACE INTO timesheet_slot (file, source, ts_minute, ticket, minutes, session_path) VALUES (?, ?, ?, ?, NULL, ?)", [file, source, m, t, sessionPath]);
  }
  return minutes.size;
}

export function subagentFilesOf(mainFile: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(join(mainFile.slice(0, -".jsonl".length), "subagents"));
  return out;
}

const yieldTurn = () => new Promise<void>((r) => setTimeout(r, 0));

/** Files already written, by (size, mtime); kept by the caller for the life of the Worker. */
export type SlotMemory = Map<string, string>;

/**
 * Claude slots of every account: each main transcript and each `<session>/subagents/**.jsonl` whose (size, mtime) is new to `memory`
 * is read and written, one transaction per chunk of CHUNK_FILES files (the S7 pattern). A subagent file points at its parent session's path.
 * Returns the number of files written.
 */
export async function scanTimesheet(db: Db, accounts: readonly { id: string; dir: string }[], memory: SlotMemory): Promise<number> {
  const work: { file: string; sig: string; sessionPath: string }[] = [];
  for (const acc of accounts) {
    for (const f of listTranscripts(acc.dir)) {
      const add = (file: string, sig: string, sessionPath: string) => {
        if (memory.get(file) !== sig) work.push({ file, sig, sessionPath });
      };
      add(f.path, `${f.size}:${f.mtime}`, f.path);
      for (const sub of subagentFilesOf(f.path)) {
        try {
          const st = statSync(sub);
          add(sub, `${st.size}:${st.mtimeMs}`, f.path);
        } catch {
          // vanished between listing and stat
        }
      }
    }
  }
  let written = 0;
  for (let i = 0; i < work.length; i += CHUNK_FILES) {
    const read: { file: string; sig: string; sessionPath: string; lines: string[] }[] = [];
    for (const w of work.slice(i, i + CHUNK_FILES)) {
      try {
        read.push({ ...w, lines: readFileSync(w.file, "utf8").split("\n") });
      } catch {
        // unreadable: tried again next time
      }
    }
    db.transaction(() => {
      for (const r of read) {
        writeTimesheetSlots(db, r.file, "claude", r.sessionPath, r.lines);
        memory.set(r.file, r.sig);
        written++;
      }
    });
    await yieldTurn();
  }
  return written;
}
