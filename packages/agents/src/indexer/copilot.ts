import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core";
import { CHUNK_FILES } from "./scan";
import { writeTimesheetSlots, type SlotMemory } from "./timesheet";

/** Flat `key: value` YAML; a block scalar (`|-`, `>`) is joined into one line. */
export function parseSimpleYaml(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (!key) continue;
    if (/^[|>][+-]?$/.test(val)) {
      const indent = line.length - line.trimStart().length;
      const block: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1] as string;
        if (next.trim() === "") {
          block.push("");
          i++;
          continue;
        }
        if (next.length - next.trimStart().length <= indent) break;
        block.push(next.trim());
        i++;
      }
      while (block.length && block[block.length - 1] === "") block.pop();
      val = block.join(" ").trim();
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

const yieldTurn = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Copilot slots: `<home>/.copilot/session-state/<id>/workspace.yaml` + `events.jsonl` (no folder, no rows). Ticket = branch, else name, else summary.
 * Also writes the file's `session` row (account `copilot`, path = events file). `memory` skips files whose (size, mtime) was written already.
 * Returns the number of files written.
 */
export async function scanCopilot(db: Db, home: string, _now: number, memory?: SlotMemory): Promise<number> {
  const root = join(home, ".copilot", "session-state");
  if (!existsSync(root)) return 0;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return 0;
  }
  const work: { id: string; events: string; sig: string; size: number; mtime: number; ws: Record<string, string>; lines: string[] }[] = [];
  for (const id of names) {
    const dir = join(root, id);
    const events = join(dir, "events.jsonl");
    try {
      const st = statSync(events);
      const sig = `${st.size}:${st.mtimeMs}`;
      if (memory?.get(events) === sig) continue;
      const ws = parseSimpleYaml(readFileSync(join(dir, "workspace.yaml"), "utf8"));
      work.push({ id, events, sig, size: st.size, mtime: Math.floor(st.mtimeMs), ws, lines: readFileSync(events, "utf8").split("\n") });
    } catch {
      // not a session folder
    }
  }
  let written = 0;
  for (let i = 0; i < work.length; i += CHUNK_FILES) {
    db.transaction(() => {
      for (const w of work.slice(i, i + CHUNK_FILES)) {
        const ticket = w.ws.branch || w.ws.name || w.ws.summary || "";
        writeTimesheetSlots(db, w.events, "copilot", w.events, w.lines, ticket);
        db.run("INSERT OR REPLACE INTO session (id, account, path, size, mtime, title, cwd, git_branch) VALUES (?, 'copilot', ?, ?, ?, ?, ?, ?)", [
          w.id,
          w.events,
          w.size,
          w.mtime,
          w.ws.name || w.ws.summary || null,
          w.ws.cwd || null,
          w.ws.branch || null,
        ]);
        memory?.set(w.events, w.sig);
        written++;
      }
    });
    await yieldTurn();
  }
  return written;
}
