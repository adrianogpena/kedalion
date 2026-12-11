import type { Db } from "@kedalion/core";

export interface CachedValue {
  data: unknown;
  fetchedAt: number;
}

/** The last data of each source key in the core `collector_cache` table. */
export function createCache(db: Db) {
  return {
    read(key: string): CachedValue | undefined {
      const row = db.get<{ value: string | null; fetched_at: number | null }>("select value, fetched_at from collector_cache where key = ?", [key]);
      if (!row || row.value === null) return undefined;
      try {
        return { data: JSON.parse(row.value), fetchedAt: row.fetched_at ?? 0 };
      } catch {
        return undefined;
      }
    },
    delete(key: string): void {
      db.run("delete from collector_cache where key = ?", [key]);
    },
    write(key: string, data: unknown, fetchedAt: number): void {
      const value = JSON.stringify(data);
      if (value === undefined) return;
      db.run(
        "insert into collector_cache (key, value, fetched_at, etag) values (?, ?, ?, null) on conflict(key) do update set value = excluded.value, fetched_at = excluded.fetched_at",
        [key, value, fetchedAt],
      );
    },
  };
}

export type Cache = ReturnType<typeof createCache>;
