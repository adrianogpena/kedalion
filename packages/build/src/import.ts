import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { coreMigration1, INSTANCE_FILE, type Db } from "@kedalion/core";
import { processAlive } from "@kedalion/platform/process";
import { importState, markImport } from "@kedalion/store/import/engine";
import { openStoreDb, userVersion } from "@kedalion/store/migrate";
import { dataHome } from "./install/env";

export const RUNNING_TEXT = "Kedalion is running. Close it first; the import runs at the next start.";
export const FINAL_RAN_TEXT = "The final import already ran. Use --force to run it again.";
export const FROM_TEXT = "--from wants a folder.";

export interface ImportCommandDeps {
  home: string;
  /** The text of a file, or undefined when it is missing. */
  readText(file: string): string | undefined;
  processAlive(pid: number): boolean;
  /** Opens the db for writing, creating the file when missing. */
  openDb(file: string): Db;
  dbExists(file: string): boolean;
  print(line: string): void;
  error(line: string): void;
}

export interface ImportArgs {
  from?: string;
  final: boolean;
  force: boolean;
  error?: string;
}

export function parseImportArgs(argv: string[]): ImportArgs {
  const out: ImportArgs = { final: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--final") out.final = true;
    else if (a === "--force") out.force = true;
    else if (a === "--from") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return { ...out, error: FROM_TEXT };
      out.from = v;
    } else return { ...out, error: `Unknown option ${a}.` };
  }
  return out;
}

function livePid(deps: ImportCommandDeps): boolean {
  const text = deps.readText(join(deps.home, INSTANCE_FILE));
  if (text === undefined) return false;
  try {
    const pid = (JSON.parse(text) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && deps.processAlive(pid);
  } catch {
    return false;
  }
}

/** `bun run import [--from <home>] [--final] [--force]`: marks a run pending; the run itself happens at the next start. */
export function runImportCommand(argv: string[], deps: ImportCommandDeps): number {
  const args = parseImportArgs(argv);
  if (args.error) {
    deps.error(args.error);
    return 1;
  }
  if (livePid(deps)) {
    deps.error(RUNNING_TEXT);
    return 1;
  }
  const file = join(deps.home, "kedalion.db");
  const existed = deps.dbExists(file);
  let db: Db | undefined;
  try {
    db = deps.openDb(file);
    if (!existed || userVersion(db) === 0) {
      db.transaction(() => {
        coreMigration1.up(db as Db);
        (db as Db).exec("pragma user_version = 1");
      });
    }
    if (importState(db).final && !args.force) {
      deps.error(FINAL_RAN_TEXT);
      return 1;
    }
    const marked = markImport(db, { from: args.from, final: args.final, force: args.force });
    if (!marked.ok) {
      deps.error(marked.message);
      return 1;
    }
  } catch (err) {
    deps.error(`import failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
  deps.print(`Import marked${args.final ? " (final)" : ""}${args.from ? ` from ${args.from}` : ""}.`);
  deps.print("It runs at the next start (bun start); the report is written to migration-report.json in the data folder.");
  return 0;
}

export function realImportDeps(env: Record<string, string | undefined> = process.env): ImportCommandDeps {
  const home = dataHome(env);
  return {
    home,
    readText(file) {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
    processAlive,
    openDb(file) {
      mkdirSync(home, { recursive: true });
      return openStoreDb(file);
    },
    dbExists: (file) => existsSync(file),
    print: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

if (import.meta.main) process.exit(runImportCommand(process.argv.slice(2), realImportDeps()));
