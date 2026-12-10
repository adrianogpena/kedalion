import type { Db } from "@kedalion/core";
import type { OpenedBy } from "../types";

export interface SavedTab {
  url: string;
  owner: string;
  pinned: string | null;
  openedBy: OpenedBy;
}
type State = { tabs: SavedTab[]; active: number };

const KEY = "browser.tabs";

/** runtime_state key `browser.tabs` {tabs, active}; debounced 300 ms; `clear()` on a clean stop. */
export function createSavedTabs(db: Db, opts: { debounceMs?: number } = {}) {
  const delay = opts.debounceMs ?? 300;
  let pending: State | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const write = () => {
    cancel();
    if (!pending) return;
    const state = pending;
    pending = undefined;
    db.run(
      "insert into runtime_state(key, value, updated_at) values(?, ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at",
      [KEY, JSON.stringify(state), Date.now()],
    );
  };
  return {
    schedule(state: State): void {
      pending = state;
      cancel();
      timer = setTimeout(write, delay);
    },
    flush(): void {
      write();
    },
    load(): State | undefined {
      const row = db.get<{ value: string }>("select value from runtime_state where key = ?", [KEY]);
      if (!row) return undefined;
      try {
        const v = JSON.parse(row.value) as Partial<State>;
        return Array.isArray(v.tabs) ? { tabs: v.tabs, active: typeof v.active === "number" ? v.active : 0 } : undefined;
      } catch {
        return undefined;
      }
    },
    clear(): void {
      cancel();
      pending = undefined;
      db.run("delete from runtime_state where key = ?", [KEY]);
    },
  };
}
