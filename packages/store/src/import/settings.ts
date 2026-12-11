// g13: settings.json to config.json, secrets.json, import-seed.json, approvals.
// Spec: import.md L38-41 (settings.json, secrets.json), L74-112 (settings key map, dropped keys), L113-127 (seed), L128-131 (approvals), L28 (unreadable secrets), L24-26 (wildcards).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { restrict } from "@kedalion/platform/fileperms";
import { writeJson } from "@kedalion/platform/json-file";
import { createConfigWriter, preImportCopy } from "../config-writer";
import { isObj, mapSettings } from "./key-map";
import type { ImportContext, ImportSource } from "./types";

const REF = /^[\w.:-]{1,200}$/;
const HASH = /^[0-9a-f]{64}$/;

function setPath(obj: Record<string, unknown>, key: string, value: unknown): void {
  const segs = key.split(".");
  let cur = obj;
  for (const s of segs.slice(0, -1)) {
    const next = cur[s];
    if (isObj(next)) cur = next;
    else {
      const made: Record<string, unknown> = {};
      cur[s] = made;
      cur = made;
    }
  }
  cur[segs[segs.length - 1] as string] = value;
}

function getPath(obj: Record<string, unknown>, key: string): unknown {
  let cur: unknown = obj;
  for (const s of key.split(".")) {
    if (!isObj(cur)) return undefined;
    cur = cur[s];
  }
  return cur;
}

function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  for (const [k, v] of Object.entries(over)) {
    const cur = base[k];
    if (isObj(v) && isObj(cur)) deepMerge(cur, v);
    else base[k] = v;
  }
  return base;
}

function removePath(obj: Record<string, unknown>, segs: string[]): boolean {
  let cur: unknown = obj;
  for (const s of segs.slice(0, -1)) {
    cur = Array.isArray(cur) ? cur[Number(s)] : isObj(cur) ? cur[s] : undefined;
    if (cur === undefined || cur === null) return false;
  }
  const last = segs[segs.length - 1] as string;
  if (Array.isArray(cur)) {
    const i = Number(last);
    if (!Number.isInteger(i) || i < 0 || i >= cur.length) return false;
    cur.splice(i, 1);
    return true;
  }
  if (isObj(cur) && Object.hasOwn(cur, last)) {
    delete cur[last];
    return true;
  }
  return false;
}

function readObject(file: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The `settings.json` source (id `settings.json`, `config: true`). Parts of the file that go to tables belong to g15. */
export function settingsSources(): ImportSource[] {
  return [
    {
      id: "settings.json",
      file: "settings.json",
      config: true,
      prepare(json, ctx) {
        if (!isObj(json)) throw new Error("not an object");
        const counts = mapSettings(json, {
          keys: new Set(ctx.helpers.configKeys()),
          userHome: homedir(),
          drop: ctx.drop,
          set: (key, value) => setPath(ctx.config, key, value),
        });
        return () => counts;
      },
    },
  ];
}

/** Decrypts every ref of the old `secrets.json` (read only). `unreadable` lists the refs that failed; a corrupt file gives no refs and `corrupt: true`. */
export function readOldSecrets(from: string, decrypt: (blob: Uint8Array) => Uint8Array | undefined): { values: Map<string, string>; unreadable: string[]; corrupt: boolean } {
  const values = new Map<string, string>();
  const unreadable: string[] = [];
  const file = join(from, "secrets.json");
  if (!existsSync(file)) return { values, unreadable, corrupt: false };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { values, unreadable, corrupt: true };
  }
  if (!isObj(json) || json.version !== 1 || !isObj(json.items)) return { values, unreadable, corrupt: true };
  const items = Object.entries(json.items);
  if (items.some(([ref, blob]) => !REF.test(ref) || typeof blob !== "string")) return { values, unreadable, corrupt: true };
  for (const [ref, blob] of items as [string, string][]) {
    let plain: Uint8Array | undefined;
    try {
      plain = decrypt(new Uint8Array(Buffer.from(blob, "base64")));
    } catch {
      plain = undefined;
    }
    if (plain) values.set(ref, Buffer.from(plain).toString("utf8"));
    else unreadable.push(ref);
  }
  return { values, unreadable, corrupt: false };
}

/** `import-seed.json` of the source home; `{}` when absent or corrupt (reported). */
export function readSeed(from: string, drop: (path: string, message: string) => void): Record<string, unknown> {
  const file = join(from, "import-seed.json");
  if (!existsSync(file)) return {};
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (isObj(v)) return v;
  } catch {
    // reported below
  }
  drop("import-seed.json", "corrupt source, seed skipped");
  return {};
}

function readHashes(file: string): string[] | undefined {
  const v = readObject(file);
  if (!v || !Array.isArray(v.sha256)) return undefined;
  return v.sha256.filter((h): h is string => typeof h === "string" && HASH.test(h));
}

/** Appends hashes to `<home>/agents/approved-hooks.json` (0600, atomic); nothing is written when none is new. */
async function appendApprovals(ctx: ImportContext, extra: string[]): Promise<void> {
  const target = join(ctx.home, "agents", "approved-hooks.json");
  const add = [...extra];
  if (ctx.from !== ctx.home) {
    const src = join(ctx.from, "agents", "approved-hooks.json");
    if (existsSync(src)) {
      const hashes = readHashes(src);
      if (hashes) add.push(...hashes);
      else ctx.drop("agents/approved-hooks.json", "corrupt source");
    }
  }
  const have = readHashes(target) ?? [];
  const seen = new Set(have);
  const fresh = add.filter((h) => HASH.test(h) && !seen.has(h) && seen.add(h));
  if (!fresh.length) return;
  mkdirSync(join(ctx.home, "agents"), { recursive: true });
  await writeJson(target, { sha256: [...have, ...fresh] }, { mode: 0o600 });
  restrict(target);
}

/** The shortest unit to remove for a failing path: a profile entry, else the config key, else the path itself. */
function removalSegments(path: string, keys: Set<string>): string[] {
  const segs = path.split(".");
  if (segs[0] === "terminal" && segs[1] === "profiles" && /^\d+$/.test(segs[2] ?? "")) return segs.slice(0, 3);
  for (let n = segs.length; n >= 1; n--) if (keys.has(segs.slice(0, n).join("."))) return segs.slice(0, n);
  return segs;
}

/** After every source: applies the seed to keys still unset, drops invalid values with report lines, writes config.json (pre-import copy first) and appends the approvals. */
export async function finishConfig(ctx: ImportContext): Promise<void> {
  const file = join(ctx.home, "config.json");
  const keys = new Set(ctx.helpers.configKeys());

  let base: Record<string, unknown> = {};
  const existing = readObject(file);
  if (existing && ctx.helpers.parseConfig(structuredClone(existing)).ok) base = existing;

  const merged = deepMerge(structuredClone(base), structuredClone(ctx.config));
  const applySeed = (key: string, value: unknown) => {
    if (keys.has(key)) {
      if (getPath(merged, key) === undefined) setPath(merged, key, value);
    } else if (isObj(value)) for (const [k, v] of Object.entries(value)) applySeed(`${key}.${k}`, v);
  };
  for (const [k, v] of Object.entries(ctx.seed)) applySeed(k, v);

  const changed = JSON.stringify(merged) !== JSON.stringify(base);
  let written: Record<string, unknown> | undefined;
  if (changed) {
    let parsed = ctx.helpers.parseConfig(structuredClone(merged));
    for (let round = 0; !parsed.ok; round++) {
      const issue = parsed.issues[0];
      if (!issue || round > 1000) throw new Error("config does not validate");
      if (!removePath(merged, removalSegments(issue.path, keys))) throw new Error(`cannot remove invalid value at ${issue.path || "root"}`);
      ctx.drop(`config.json:${issue.path}`, issue.message);
      parsed = ctx.helpers.parseConfig(structuredClone(merged));
    }
    mkdirSync(ctx.home, { recursive: true });
    preImportCopy(file);
    await createConfigWriter().write(file, parsed.value);
    written = parsed.value;
  }
  await appendApprovals(ctx, written ? ctx.helpers.approvalHashes(written) : []);
}
