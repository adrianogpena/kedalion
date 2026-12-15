/** The recovery journal rows of the open buffers (explorer.md L343-351). */
import type { JournalEntry } from "@kedalion/contract/explorer";
import { utf8Size } from "../model/save-text";
import { explorerBuffersStrings as S } from "@kedalion/strings";
import type { StateDeps } from "../types";

const TICK_MS = 3000;
const MAX_BYTES = 5_000_000;

export type JournalData = Omit<JournalEntry, "tabId" | "savedAt">;
export interface JournalRow {
  /** Stays the same while the buffer lives. */
  id: object;
  /** The first holder. */
  tabId: string;
  name: string;
  data: JournalData;
}

export interface JournalWriter {
  /** A row the server already has; the next change replaces it. */
  adopt(id: object, tabId: string): void;
  has(id: object): boolean;
  /** Writes this buffer now if its row has to move to another holder. */
  moveHolder(id: object, tabId: string): void;
  drop(id: object): Promise<void>;
  flush(opts?: { discard?: boolean }): Promise<void>;
  dispose(): void;
}

interface Sent {
  tabId: string;
  signature: string;
  draft: string;
}

/** `rows` gives the dirty buffers. */
export function createJournalWriter(deps: Pick<StateDeps, "call" | "now" | "notify">, rows: () => JournalRow[]): JournalWriter {
  const sent = new Map<object, Sent>();
  const tooLarge = new WeakSet<object>();
  let stopped = false;
  let chain: Promise<void> = Promise.resolve();

  const queue = (op: () => Promise<unknown>, failed: () => void): Promise<void> =>
    (chain = chain.then(async () => {
      try {
        await op();
      } catch {
        failed();
      }
    }));

  const remove = (tabId: string) =>
    queue(
      () => deps.call("explorer.journal.delete", { tabId }),
      () => deps.notify.errorBar("explorer", S.journalFailed),
    );

  function write(row: JournalRow): void {
    const d = row.data;
    const signature = JSON.stringify([d.project, d.path, d.untitled, d.baseEtag, d.encoding, d.eol]);
    const last = sent.get(row.id);
    if (last && last.tabId === row.tabId && last.signature === signature && last.draft === d.draft) return;
    const entry: JournalEntry = { ...d, tabId: row.tabId, savedAt: deps.now() };
    // The server limits the whole entry.
    if (utf8Size(JSON.stringify(entry)) > MAX_BYTES) {
      if (last) void drop(row.id);
      if (!tooLarge.has(row.id)) deps.notify.notice(S.journalTooLarge(row.name));
      tooLarge.add(row.id);
      return;
    }
    // Rows are keyed by file on the server: deleting the old holder after the put would delete the new row.
    if (last && last.tabId !== row.tabId) void remove(last.tabId);
    const next = { tabId: row.tabId, signature, draft: d.draft };
    sent.set(row.id, next);
    void queue(
      () => deps.call("explorer.journal.put", { tabId: row.tabId, entry }),
      () => {
        if (sent.get(row.id) === next) next.signature = "";
        deps.notify.errorBar("explorer", S.journalFailed);
      },
    );
  }

  function tick(): void {
    if (!stopped) for (const row of rows()) write(row);
  }

  function drop(id: object): Promise<void> {
    const last = sent.get(id);
    if (!last) return chain;
    sent.delete(id);
    return remove(last.tabId);
  }

  const timer = setInterval(tick, TICK_MS);

  return {
    adopt(id, tabId) {
      sent.set(id, { tabId, signature: "", draft: "" });
    },
    has: (id) => sent.has(id),
    moveHolder(id, tabId) {
      const last = sent.get(id);
      if (stopped || !last || last.tabId === tabId) return;
      const row = rows().find((r) => r.id === id);
      if (row) write(row);
    },
    drop,
    flush(opts) {
      if (opts?.discard) {
        stopped = true;
        clearInterval(timer);
        for (const id of [...sent.keys()]) void drop(id);
      } else tick();
      return chain;
    },
    dispose() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
