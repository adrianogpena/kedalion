import { createHash } from "node:crypto";
import { badRequest, late, type Db } from "@kedalion/core";

export const JOURNAL_PREFIX = "explorer.journal.";
export const JOURNAL_ENTRY_MAX = 5_000_000;
export const FLUSH_TIMEOUT_MS = 2000;

export type JournalEntry = Record<string, unknown>;

/** `<hash>` of a journal key: first 16 hex chars of sha256 over `<project>:<path>` (untitled: `untitled:<tabId>`). */
export function journalHash(entry: JournalEntry, tabId: string): string {
  const source =
    typeof entry.project === "string" && typeof entry.path === "string" ? `${entry.project}:${entry.path}` : `untitled:${tabId}`;
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

export interface Journal {
  put(tabId: string, entry: JournalEntry): void;
  delete(tabId: string): void;
  list(): JournalEntry[];
  count(): number;
  rewriteWindow(windowId: string): void;
  /** Rebuilds the `tabId -> key` index from the rows. */
  rebuild(): void;
}

export function createJournal(db: Db): Journal {
  const index = new Map<string, string>();
  const rows = () => db.all<{ key: string; value: string }>("select key, value from runtime_state where key like ?", [`${JOURNAL_PREFIX}%`]);
  const parse = (value: string): JournalEntry | undefined => {
    try {
      const v = JSON.parse(value) as unknown;
      return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JournalEntry) : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    rebuild() {
      index.clear();
      for (const r of rows()) {
        const e = parse(r.value);
        if (e && typeof e.tabId === "string") index.set(e.tabId, r.key);
      }
    },
    put(tabId, entry) {
      const value = JSON.stringify({ ...entry, tabId });
      if (Buffer.byteLength(value) > JOURNAL_ENTRY_MAX) throw badRequest();
      const key = JOURNAL_PREFIX + journalHash(entry, tabId);
      const old = index.get(tabId);
      db.transaction(() => {
        if (old && old !== key) db.run("delete from runtime_state where key = ?", [old]);
        db.run(
          "insert into runtime_state (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at",
          [key, value, Date.now()],
        );
      });
      index.set(tabId, key);
    },
    delete(tabId) {
      const key = index.get(tabId);
      if (!key) return;
      db.run("delete from runtime_state where key = ?", [key]);
      index.delete(tabId);
    },
    list() {
      const out: JournalEntry[] = [];
      for (const r of rows()) {
        const e = parse(r.value);
        if (e) out.push(e);
      }
      return out;
    },
    count: () => rows().length,
    rewriteWindow(windowId) {
      db.transaction(() => {
        for (const r of rows()) {
          const e = parse(r.value);
          if (!e) continue;
          db.run("update runtime_state set value = ?, updated_at = ? where key = ?", [JSON.stringify({ ...e, window: windowId }), Date.now(), r.key]);
        }
      });
    },
  };
}

/** Set in the module `start`. */
export const journalHolder = late<Journal>("explorer journal");

/** The shell calls this on a pop-out move: rewrites `window` of every journal row. */
export function rewriteWindow(windowId: string): void {
  journalHolder.get().rewriteWindow(windowId);
}

export type FlushAsker = (timeoutMs: number) => Promise<void>;

let asker: FlushAsker = async () => {};

/** The shell's `explorer.journal.flush` channel (server to client); the default asks nobody. */
export function setFlushAsker(fn: FlushAsker): void {
  asker = fn;
}

/** Asks every Explorer window to send its changed entries; a rejecting asker is ignored. */
export async function flushJournal(ask: FlushAsker = asker): Promise<void> {
  try {
    await ask(FLUSH_TIMEOUT_MS);
  } catch {
    // the journal keeps the last entries it has
  }
}
