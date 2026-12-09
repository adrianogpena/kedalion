import type { Db } from "./ports";

export type Decision = "clean" | "restore" | "ask";

export interface ShutdownFlags {
  clean?: boolean;
  reason?: string | null;
  uncleanCount?: number;
}

export function decide(flags: ShutdownFlags): { decision: Decision; uncleanCount: number } {
  if (flags.clean !== false) return { decision: "clean", uncleanCount: 0 };
  const stored = flags.uncleanCount ?? 0;
  if (flags.reason === "os") return { decision: "restore", uncleanCount: stored };
  const uncleanCount = stored + 1;
  return { decision: uncleanCount >= 2 ? "ask" : "restore", uncleanCount };
}

function readKey(db: Db, key: string): string | undefined {
  try {
    return db.get<{ value: string | null }>("select value from app_state where key = ?", [key])?.value ?? undefined;
  } catch {
    return undefined;
  }
}

export function readFlags(db: Db): ShutdownFlags {
  const clean = readKey(db, "shutdown.clean");
  const reason = readKey(db, "shutdown.reason");
  const count = Number.parseInt(readKey(db, "unclean_count") ?? "0", 10);
  return {
    clean: clean === undefined ? undefined : clean === "true",
    reason: reason || null,
    uncleanCount: Number.isFinite(count) ? count : 0,
  };
}

export function writeStart(db: Db, uncleanCount: number): void {
  const sql = "insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value";
  db.transaction(() => {
    db.run(sql, ["shutdown.clean", "false"]);
    db.run(sql, ["shutdown.reason", ""]);
    db.run(sql, ["unclean_count", String(uncleanCount)]);
  });
}
