import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kedalion/core";
import { listTranscripts, matchProject, tryParseTranscript, type TranscriptFile } from "../transcript/discovery";
import { agentsPendingOf, cacheStateOf, updateTally, type Tally } from "../transcript/tally";
import { ledgerRecordsOf, writeLedger, type LedgerRecord } from "./ledger";

export const CHUNK_FILES = 100;

export interface ScanResult {
  changedFiles: number;
  vanished: number;
  complete: boolean;
}

interface StoredRow {
  id: string;
  account: string;
  path: string;
  size: number;
  mtime: number;
  tokens: string | null;
  model: string | null;
}

type StoredTally = Tally & { size: number };

interface Parsed {
  file: TranscriptFile;
  account: string;
  drop: boolean;
  row?: unknown[];
  ledger?: LedgerRecord[];
}

function readTally(raw: string | null): StoredTally | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && typeof v.offset === "number" && typeof v.size === "number" ? (v as StoredTally) : null;
  } catch {
    return null;
  }
}

function subagentFiles(file: string): string[] {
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
  walk(join(file.slice(0, -".jsonl".length), "subagents"));
  return out;
}

const yieldTurn = () => new Promise<void>((r) => setTimeout(r, 0));

/** One scan over every account: only files whose (mtime, size) changed are parsed; chunks of CHUNK_FILES, one transaction each. */
export async function runScan(
  db: Db,
  opts: { accounts: { id: string; dir: string }[]; projects: { path: string }[]; quick: boolean; limit?: number; keep?: ReadonlySet<string>; now(): number },
): Promise<ScanResult> {
  const stored = new Map<string, StoredRow>();
  for (const r of db.all<StoredRow>("SELECT id, account, path, size, mtime, tokens, model FROM session")) stored.set(`${r.account}\0${r.id}`, r);
  const accountIds = new Set(opts.accounts.map((a) => a.id));

  const work: { file: TranscriptFile; account: string; prev: StoredRow | undefined }[] = [];
  const listed = new Set<string>();
  for (const acc of opts.accounts) {
    const files = listTranscripts(acc.dir, opts.quick ? { limit: opts.limit, keep: opts.keep, projectPaths: opts.projects.map((p) => p.path) } : undefined);
    for (const file of files) {
      const key = `${acc.id}\0${file.id}`;
      listed.add(key);
      const prev = stored.get(key);
      const changed = !prev || prev.size !== file.size || prev.mtime !== file.mtime || prev.path !== file.path;
      const prevT = readTally(prev?.tokens ?? null);
      const needsTally = !opts.quick && (prevT?.size !== file.size || (prev?.model == null && prevT?.lastContext !== undefined && prevT.model === undefined));
      if (changed || needsTally) work.push({ file, account: acc.id, prev });
    }
  }

  let changedFiles = 0;
  for (let i = 0; i < work.length; i += CHUNK_FILES) {
    const parsed: Parsed[] = [];
    for (const { file, account, prev } of work.slice(i, i + CHUNK_FILES)) {
      let info;
      try {
        info = tryParseTranscript(file.path, { size: file.size, mtime: file.mtime });
      } catch {
        continue;
      }
      if (!info) {
        parsed.push({ file, account, drop: true });
        continue;
      }
      let tokens: string | null = prev?.tokens ?? null;
      let offset = 0;
      let ledger: LedgerRecord[] | undefined;
      let prevTally = readTally(prev?.tokens ?? null);
      if (prevTally && prev?.model == null && prevTally.lastContext !== undefined && prevTally.model === undefined) prevTally = null;
      if (prevTally) offset = prevTally.offset;
      if (!opts.quick) {
        try {
          const t = updateTally(file.path, file.size, prevTally);
          offset = t.offset;
          info.model ??= t.model ?? null;
          tokens = JSON.stringify({ ...t, size: file.size });
          ledger = ledgerRecordsOf(file.path, info.cwd ?? "");
          for (const sub of subagentFiles(file.path)) ledger.push(...ledgerRecordsOf(sub, info.cwd ?? ""));
        } catch {
          continue;
        }
      }
      let cacheState = null;
      let pending: number | null = null;
      try {
        cacheState = cacheStateOf(file.path, file.size);
        pending = agentsPendingOf(file.path, file.size);
      } catch {
        // tail facts are optional
      }
      const project = info.cwd ? matchProject(info.cwd, opts.projects) : null;
      parsed.push({
        file,
        account,
        drop: false,
        ledger,
        row: [
          file.id,
          account,
          file.path,
          file.size,
          file.mtime,
          offset,
          info.title,
          info.customTitle,
          info.aiTitle,
          info.firstPrompt,
          JSON.stringify(info.promptKeys),
          info.cwd,
          info.gitBranch,
          project,
          info.model,
          tokens,
          pending,
          cacheState ? JSON.stringify(cacheState) : null,
        ],
      });
    }
    db.transaction(() => {
      const now = opts.now();
      for (const p of parsed) {
        if (p.drop) {
          db.run("DELETE FROM session WHERE id = ? AND account = ?", [p.file.id, p.account]);
          continue;
        }
        db.run(
          `INSERT OR REPLACE INTO session (id, account, path, size, mtime, offset, title, custom_title, ai_title, first_prompt, prompt_keys, cwd, git_branch, project, model, tokens, agents_pending, cache_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          p.row as never[],
        );
        if (p.ledger) writeLedger(db, p.file.path, p.file.id, p.account, p.ledger, now);
        changedFiles++;
      }
    });
    await yieldTurn();
  }

  const gone: StoredRow[] = [];
  for (const [key, row] of stored) {
    if (listed.has(key) || !accountIds.has(row.account)) continue;
    if (!existsSync(row.path)) gone.push(row);
  }
  if (gone.length) db.transaction(() => gone.forEach((r) => db.run("DELETE FROM session WHERE id = ? AND account = ?", [r.id, r.account])));

  return { changedFiles, vanished: gone.length, complete: !opts.quick };
}
