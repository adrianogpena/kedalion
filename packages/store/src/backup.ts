import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { join } from "node:path";
import { AppError } from "../../contract/src/index";
import type { Db } from "@kedalion/core/ports";
import { openDb, openReadOnly } from "@kedalion/platform/sqlite";

export const BACKUP_MSG = {
  notValid: "This folder is not a valid backup.",
  newer: "This backup is from a newer Kedalion.",
  none: "Choose a backup.",
  wrongPassphrase: "Wrong passphrase.",
  vaultNotValid: "This is not a valid vault file.",
} as const;

export const KEEP_PLAIN = 7;
export const KEEP_PRE_MIGRATION = 3;
export const VAULT_FILE = "vault.kdvault";
const KDF = { N: 32768, r: 8, p: 1 } as const;
const STAMP_RE = /^(\d{8}-\d{6})(-pre-v(\d+))?(-\d+)?$/;

export const backupsDir = (home: string) => join(home, "backups");

export function utcStamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

function stampToIso(stamp: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : "";
}

// ---- vault export file ----

export interface VaultFile {
  version: 1;
  kdf: "scrypt";
  N: number;
  r: number;
  p: number;
  salt: string;
  nonce: string;
  data: string;
}

export class WrongPassphrase extends Error {
  override name = "WrongPassphrase";
}

const deriveKey = (passphrase: string, salt: Buffer, N: number, r: number, p: number) =>
  scryptSync(passphrase, salt, 32, { N, r, p, maxmem: 256 * N * r });

/** Plaintext `{"<ref>":"<value>"}`, AES-256-GCM, key from scrypt over the passphrase. */
export function encryptVault(values: Record<string, string>, passphrase: string): VaultFile {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, salt, KDF.N, KDF.r, KDF.p), nonce);
  const data = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { version: 1, kdf: "scrypt", ...KDF, salt: salt.toString("base64"), nonce: nonce.toString("base64"), data: data.toString("base64") };
}

/** Throws `WrongPassphrase` when the GCM tag fails, an `Error` for a file that is not a vault file. */
export function decryptVault(file: unknown, passphrase: string): Record<string, string> {
  const f = file as Partial<VaultFile> | null;
  if (!f || f.version !== 1 || f.kdf !== "scrypt" || typeof f.salt !== "string" || typeof f.nonce !== "string" || typeof f.data !== "string") {
    throw new Error(BACKUP_MSG.vaultNotValid);
  }
  const raw = Buffer.from(f.data, "base64");
  if (raw.length < 16) throw new Error(BACKUP_MSG.vaultNotValid);
  const N = f.N ?? KDF.N;
  const key = deriveKey(passphrase, Buffer.from(f.salt, "base64"), N, f.r ?? KDF.r, f.p ?? KDF.p);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(f.nonce, "base64"));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  let text: string;
  try {
    text = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    throw new WrongPassphrase(BACKUP_MSG.wrongPassphrase);
  }
  return JSON.parse(text) as Record<string, string>;
}

// ---- backup ----

export interface VaultEntry {
  ref: string;
  /** undefined = the secret could not be decrypted: left out and counted. */
  value: string | undefined;
}

export interface BackupOptions {
  home: string;
  now?: () => Date;
  /** Set for a pre-migration backup: the old `user_version`. */
  preVersion?: number;
  /** Only the manual "Export vault" passes this. */
  vault?: { passphrase: string; entries: VaultEntry[] };
  keepPlain?: number;
  keepPre?: number;
}

export interface BackupResult {
  id: string;
  path: string;
  unreadable: number;
}

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

function tableExists(db: Db, name: string): boolean {
  return db.get("select 1 as x from sqlite_master where type = 'table' and name = ?", [name]) !== undefined;
}

function clearRuntimeState(file: string): void {
  const copy = openDb(file);
  try {
    if (tableExists(copy, "runtime_state")) copy.exec("delete from runtime_state");
    copy.exec("pragma journal_mode = delete");
  } finally {
    copy.close();
  }
}

function dirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function uniqueName(root: string, base: string): string {
  let name = base;
  for (let n = 2; existsSync(join(root, name)); n++) name = `${base}-${n}`;
  return name;
}

/** Writes a backup of the live `db` into a temp folder, renames it when complete, then rotates. */
export function createBackup(db: Db, opts: BackupOptions): BackupResult {
  const root = backupsDir(opts.home);
  mkdirSync(root, { recursive: true });
  const tmp = join(root, `.tmp-${randomBytes(4).toString("hex")}`);
  mkdirSync(tmp);
  let unreadable = 0;
  try {
    const dbCopy = join(tmp, "kedalion.db");
    db.exec(`vacuum into ${sqlString(dbCopy)}`);
    clearRuntimeState(dbCopy);
    const config = join(opts.home, "config.json");
    if (existsSync(config)) cpSync(config, join(tmp, "config.json"));
    const tickets = join(opts.home, "tickets");
    if (existsSync(tickets)) cpSync(tickets, join(tmp, "tickets"), { recursive: true });
    if (opts.vault) {
      const values: Record<string, string> = {};
      for (const e of opts.vault.entries) {
        if (e.value === undefined) unreadable++;
        else values[e.ref] = e.value;
      }
      writeFileSync(join(tmp, VAULT_FILE), `${JSON.stringify(encryptVault(values, opts.vault.passphrase))}\n`);
    }
    const stamp = utcStamp((opts.now ?? (() => new Date()))());
    const pre = opts.preVersion;
    const base = pre === undefined ? stamp : `${stamp}-pre-v${pre}`;
    if (pre !== undefined) removeSameVersion(root, pre);
    const id = uniqueName(root, base);
    renameSync(tmp, join(root, id));
    rotate(root, opts.keepPlain ?? KEEP_PLAIN, opts.keepPre ?? KEEP_PRE_MIGRATION);
    return { id, path: join(root, id), unreadable };
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

/** A pre-migration backup replaces an existing folder of the same old version. */
function removeSameVersion(root: string, version: number): void {
  for (const name of dirs(root)) {
    const m = STAMP_RE.exec(name);
    if (m?.[3] === String(version) && !existsSync(join(root, name, VAULT_FILE))) {
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

/** Newest `keepPlain` plain folders and newest `keepPre` pre-migration ones stay; a folder with a vault never goes. */
export function rotate(root: string, keepPlain = KEEP_PLAIN, keepPre = KEEP_PRE_MIGRATION): string[] {
  const removed: string[] = [];
  const names = dirs(root)
    .filter((n) => STAMP_RE.test(n) && !existsSync(join(root, n, VAULT_FILE)))
    .sort()
    .reverse();
  const plain = names.filter((n) => !STAMP_RE.exec(n)?.[2]);
  const pre = names.filter((n) => STAMP_RE.exec(n)?.[2]);
  for (const n of [...plain.slice(keepPlain), ...pre.slice(keepPre)]) {
    try {
      rmSync(join(root, n), { recursive: true, force: true });
      removed.push(n);
    } catch {
      // kept; retried at the next rotation
    }
  }
  return removed;
}

export interface BackupInfo {
  id: string;
  createdAt: string;
  hasVault: boolean;
  sizeBytes: number;
}

function sizeOf(path: string): number {
  let total = 0;
  for (const e of readdirSync(path, { withFileTypes: true })) {
    const p = join(path, e.name);
    try {
      total += e.isDirectory() ? sizeOf(p) : statSync(p).size;
    } catch {
      // vanished while counting
    }
  }
  return total;
}

/** Newest first; folders starting with `.` (temp folders) are ignored. */
export function listBackups(home: string): BackupInfo[] {
  const root = backupsDir(home);
  return dirs(root)
    .map((id) => {
      const path = join(root, id);
      const m = STAMP_RE.exec(id);
      const createdAt = (m && stampToIso(m[1] as string)) || statSync(path).mtime.toISOString();
      return { id, createdAt, hasVault: existsSync(join(path, VAULT_FILE)), sizeBytes: sizeOf(path) };
    })
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
}

export type FolderCheck = "ok" | "invalid" | "newer";

/** A backup folder holds a readable `kedalion.db`; its `user_version` must not exceed `knownVersion`. */
export function checkBackupFolder(path: string, knownVersion: number): FolderCheck {
  const file = join(path, "kedalion.db");
  if (!existsSync(file)) return "invalid";
  let db: Db | undefined;
  try {
    db = openReadOnly(file);
    db.get("select count(*) as n from sqlite_master");
    const v = Number(db.get<{ user_version: number | bigint }>("pragma user_version")?.user_version ?? 0);
    return v > knownVersion ? "newer" : "ok";
  } catch {
    return "invalid";
  } finally {
    try {
      db?.close();
    } catch {
      // nothing to do
    }
  }
}

const plainId = (id: string) => id !== "" && id !== "." && id !== ".." && !/[\\/]/.test(id);

/** Throws `AppError` kind `invalid`: `backupNone`, `backupNotValid`, `backupNewer`. Returns the folder path. */
export function validateBackup(home: string, id: string | undefined, knownVersion: number): string {
  if (!id) throw new AppError("invalid", "backupNone", BACKUP_MSG.none);
  const path = join(backupsDir(home), id);
  if (!plainId(id) || !existsSync(path) || !statSync(path).isDirectory()) {
    throw new AppError("invalid", "backupNotValid", BACKUP_MSG.notValid);
  }
  const check = checkBackupFolder(path, knownVersion);
  if (check === "invalid") throw new AppError("invalid", "backupNotValid", BACKUP_MSG.notValid);
  if (check === "newer") throw new AppError("invalid", "backupNewer", BACKUP_MSG.newer);
  return path;
}

export const restorePendingDir = (home: string) => join(home, "restore.pending");

/** Validates the backup, then copies it to `restore.pending/` (an older pending folder is replaced). */
export function stageRestore(home: string, id: string | undefined, knownVersion: number): void {
  const path = validateBackup(home, id, knownVersion);
  const pending = restorePendingDir(home);
  rmSync(pending, { recursive: true, force: true });
  try {
    cpSync(path, pending, { recursive: true });
  } catch (err) {
    rmSync(pending, { recursive: true, force: true });
    throw err;
  }
}

/** Quit guard cancelled after Restore. */
export function cancelRestore(home: string): void {
  rmSync(restorePendingDir(home), { recursive: true, force: true });
}
