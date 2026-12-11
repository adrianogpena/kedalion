import type { Db } from "@kedalion/core";

export type BaselineMode = "restore" | "clean" | "ask";

/** What a consumer does with the data of a poll: `wait` (crash dialog open), `seed` (record only), `compare` (against `previous`), `live` (baseline already set this run). */
export type BaselinePhase = "wait" | "seed" | "compare" | "live";

let mode: BaselineMode = "clean";

/** Set from the crash decision at start (P3): `restore`, `clean` or `ask` (dialog open). */
export function setBaselineMode(next: BaselineMode): void {
  mode = next;
}

/** The crash dialog was answered: `restore` compares the first poll with the persisted baseline, `clean` seeds it silently. */
export function answer(answered: Exclude<BaselineMode, "ask">): void {
  mode = answered;
}

export const baselineMode = (): BaselineMode => mode;

export const baselineKey = (sourceKey: string) => `collector.baseline.${sourceKey}`;

/** Baselines in `runtime_state`; pending per source key until its first successful poll after the mode is known. */
export function createBaseline(db: Db, now: () => number = Date.now) {
  const established = new Set<string>();
  const load = (key: string): unknown => {
    const row = db.get<{ value: string | null }>("select value from runtime_state where key = ?", [baselineKey(key)]);
    if (!row || row.value === null) return undefined;
    try {
      return JSON.parse(row.value);
    } catch {
      return undefined;
    }
  };
  const save = (key: string, snapshot: unknown) => {
    const value = JSON.stringify(snapshot);
    if (value === undefined) return;
    db.run(
      "insert into runtime_state (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at",
      [baselineKey(key), value, now()],
    );
  };
  return {
    /** Forgets the baseline of `key` and of every `key|...`; the next `consume` seeds (waits while mode is `ask`). */
    reset(key: string): void {
      const base = baselineKey(key);
      db.run("delete from runtime_state where key = ? or substr(key, 1, ?) = ?", [base, base.length + 1, `${base}|`]);
      for (const k of [...established]) if (k === key || k.startsWith(`${key}|`)) established.delete(k);
    },
    load,
    pending: (key: string) => !established.has(key),
    /**
     * Call with the snapshot of each successful poll of `key`. The persisted baseline is only touched
     * once the mode is known; a poll that returns `wait` must not seed, compare or toast.
     */
    consume(key: string, snapshot: unknown): { phase: BaselinePhase; previous?: unknown } {
      if (established.has(key)) {
        save(key, snapshot);
        return { phase: "live" };
      }
      if (mode === "ask") return { phase: "wait" };
      established.add(key);
      if (mode === "restore") {
        const previous = load(key);
        save(key, snapshot);
        return previous === undefined ? { phase: "seed" } : { phase: "compare", previous };
      }
      save(key, snapshot);
      return { phase: "seed" };
    },
  };
}

export type Baseline = ReturnType<typeof createBaseline>;
