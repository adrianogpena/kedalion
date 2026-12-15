// g12: pending mark, attempts, stable reads, content hashes, one transaction per source, the report.
// Spec: import.md L14-32 (rules), L140-160 (cutover: trigger, --final, --force); lifecycle.md L24 (step 5); app.md L321-327 (import command).
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core/ports";
import { dpapi } from "@kedalion/platform/win/dpapi";
import { finishConfig, readOldSecrets, readSeed } from "./settings";
import { importSources } from "./sources";
import type { Counts, ImportContext, ImportOptions, ImportReport, ImportSource, SourceReport } from "./types";

export interface ImportState {
  pending: boolean;
  attempts: number;
  from?: string;
  /** The pending run is the final one. */
  markFinal: boolean;
  /** A final run already succeeded. */
  final: boolean;
}

export const IMPORT_ATTEMPTS_MAX = 2;

const UPSERT = "insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value";

function readKey(db: Db, key: string): string | undefined {
  return db.get<{ value: string | null }>("select value from app_state where key = ?", [key])?.value ?? undefined;
}

/** Reads `import.*` from `app_state`; a db without the table reads as nothing pending. */
export function importState(db: Db): ImportState {
  try {
    const pending = readKey(db, "import.pending");
    const attempts = Number(readKey(db, "import.attempts") ?? "0");
    return {
      pending: pending !== undefined && pending !== "" && pending !== "0",
      attempts: Number.isFinite(attempts) ? attempts : 0,
      from: readKey(db, "import.from") || undefined,
      markFinal: pending === "final",
      final: readKey(db, "import.final") === "true",
    };
  } catch {
    return { pending: false, attempts: 0, markFinal: false, final: false };
  }
}

/** `bun run import`: marks a run pending and resets the attempts. Refuses (returns the message) after a final run without `force`. */
export function markImport(db: Db, opts: { from?: string; final?: boolean; force?: boolean }): { ok: true } | { ok: false; message: string } {
  if (importState(db).final && !opts.force) {
    return { ok: false, message: "A final import already ran; run import with --force to import again." };
  }
  db.transaction(() => {
    db.run(UPSERT, ["import.pending", opts.final ? "final" : "1"]);
    db.run(UPSERT, ["import.attempts", "0"]);
    if (opts.from) db.run(UPSERT, ["import.from", opts.from]);
    else db.run("delete from app_state where key = 'import.from'");
  });
  return { ok: true };
}

const IDS_KEY = "import.ids";

function loadIds(db: Db): Map<string, Map<string, string>> {
  try {
    const stored = JSON.parse(readKey(db, IDS_KEY) ?? "[]") as [string, [string, string][]][];
    return new Map(stored.map(([kind, pairs]) => [kind, new Map(pairs)]));
  } catch {
    return new Map();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reads a file until size and mtime are the same before and after; undefined when missing. */
async function stableRead(file: string): Promise<Buffer | undefined> {
  for (let i = 0; i < 6; i++) {
    let before;
    try {
      before = statSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
      throw e;
    }
    const bytes = readFileSync(file);
    const after = statSync(file);
    if (before.size === after.size && before.mtimeMs === after.mtimeMs && bytes.length === after.size) return bytes;
    await sleep(40);
  }
  throw new Error("file keeps changing");
}

const ENTROPY = new TextEncoder().encode("kedalion");
const defaultDecrypt = (blob: Uint8Array): Uint8Array | undefined => {
  if (process.platform !== "win32") return undefined;
  try {
    return dpapi(false, blob, ENTROPY) ?? undefined;
  } catch {
    return undefined;
  }
};

const zero = (source: string, hash: string): SourceReport => ({ source, hash, read: 0, written: 0, skipped: 0 });

/** Boot step `importer`: runs the pending import, or returns why it did not run. */
export async function runPendingImport(opts: ImportOptions): Promise<{ ran: true; report: ImportReport } | { ran: false; reason: "none" | "attempts" }> {
  const { db, home, vault, helpers } = opts;
  const state = importState(db);
  if (!state.pending) return { ran: false, reason: "none" };
  if (state.attempts >= IMPORT_ATTEMPTS_MAX) return { ran: false, reason: "attempts" };
  db.run(UPSERT, ["import.attempts", String(state.attempts + 1)]);

  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? (() => {});
  const from = state.from ?? home;
  const report: ImportReport = { startedAt: now(), final: state.markFinal, sources: [], dropped: [], unreadableSecrets: 0 };
  const drop = (path: string, message: string) => {
    report.dropped.push({ path, message });
  };

  const old = readOldSecrets(from, opts.decrypt ?? defaultDecrypt);
  if (old.corrupt) drop("secrets.json", "corrupt source");
  for (const ref of old.unreadable) drop(`secrets.json:${ref}`, "could not be decrypted");
  report.unreadableSecrets = old.unreadable.length;

  // Kept in app_state: a later run that skips an unchanged source still has to rewrite references to its records.
  const idMap = loadIds(db);
  const ctx: ImportContext = {
    db,
    home,
    from,
    vault,
    helpers,
    now,
    secret: (ref) => old.values.get(ref),
    seed: readSeed(from, drop),
    config: {},
    ids: {
      set(kind, oldId, newId) {
        let m = idMap.get(kind);
        if (!m) idMap.set(kind, (m = new Map()));
        m.set(oldId, newId);
      },
      get: (kind, oldId) => idMap.get(kind)?.get(oldId),
    },
    drop,
    newId: () => randomBytes(6).toString("hex"),
  };

  for (const [ref, value] of old.values) {
    try {
      await vault.set(ref, value);
    } catch {
      drop(`secrets.json:${ref}`, "could not be stored in the vault");
    }
  }

  const sources: ImportSource[] = opts.sources ?? importSources();
  const rowSql = "insert or replace into import_run (source, hash, at, counts) values (?, ?, ?, ?)";
  const deferred: { source: string; hash: string; counts: Counts }[] = [];
  const saveIds = () => {
    if (idMap.size) db.run(UPSERT, [IDS_KEY, JSON.stringify([...idMap].map(([kind, m]) => [kind, [...m]]))]);
  };

  for (const source of sources) {
    try {
      const bytes = await stableRead(join(from, source.file));
      if (!bytes) {
        report.sources.push(zero(source.id, ""));
        continue;
      }
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (db.get("select 1 as x from import_run where source = ? and hash = ?", [source.id, hash])) {
        report.sources.push(zero(source.id, hash));
        continue;
      }
      let json: unknown;
      try {
        json = JSON.parse(bytes.toString("utf8"));
      } catch {
        drop(source.id, "corrupt JSON, source skipped");
        report.sources.push(zero(source.id, hash));
        continue;
      }
      const write = await source.prepare(json, ctx);
      let counts: Counts;
      if (source.config) {
        counts = db.transaction(() => {
          saveIds();
          return write();
        });
        deferred.push({ source: source.id, hash, counts });
      } else {
        counts = db.transaction(() => {
          const c = write();
          saveIds();
          db.run(rowSql, [source.id, hash, now(), JSON.stringify(c)]);
          return c;
        });
      }
      report.sources.push({ source: source.id, hash, ...counts });
    } catch (e) {
      drop(source.id, `source failed: ${e instanceof Error ? e.message : "unknown error"}`);
      report.sources.push(zero(source.id, ""));
      log(`import: ${source.id} failed`);
    }
  }

  let configOk = true;
  try {
    await finishConfig(ctx);
    if (deferred.length) {
      db.transaction(() => {
        for (const d of deferred) db.run(rowSql, [d.source, d.hash, now(), JSON.stringify(d.counts)]);
      });
    }
  } catch (e) {
    configOk = false;
    drop("config.json", `config not written: ${e instanceof Error ? e.message : "unknown error"}`);
  }

  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "migration-report.json"), JSON.stringify(report, null, 2));
  } catch {
    log("import: report not written");
  }

  if (configOk) {
    db.transaction(() => {
      db.run("delete from app_state where key in ('import.pending', 'import.attempts', 'import.from')");
      if (state.markFinal) db.run(UPSERT, ["import.final", "true"]);
    });
  }
  return { ran: true, report };
}
