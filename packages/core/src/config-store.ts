import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { AppError, parseConfig } from "@kedalion/contract";
import type { ConfigWriter } from "./ports";

export type ConfigValue = Record<string, unknown>;

/** Structural zod schema (core has no zod dependency); handed to the contract's `parseConfig`. */
export interface ConfigSchema {
  safeParse(value: unknown): unknown;
}

export interface PatchContext {
  /** The page (control-socket id) that sent the save; confirm questions go to it. */
  page?: string;
}

export interface ConfigStoreOptions {
  file: string;
  schema: ConfigSchema;
  writer: ConfigWriter;
  /** Runs before the schema parse; a throw rejects the whole save. */
  check?(patch: ConfigValue, current: ConfigValue, ctx: PatchContext): void | Promise<void>;
  onChange?(next: ConfigValue, prev: ConfigValue): void;
  /** Publishes the `config` topic message (changed top-level keys). */
  publish?(topic: string, data: unknown): void;
}

export interface ReloadResult {
  changed: boolean;
  error?: string;
}

export interface ConfigStore {
  /** Reads the file at start; a failure leaves defaults in memory and refuses saves. */
  load(): ReloadResult;
  get(): ConfigValue;
  /** The read error that refuses saves, if any. */
  readError(): string | undefined;
  patch(patch: ConfigValue, ctx?: PatchContext): Promise<ConfigValue>;
  reload(): ReloadResult;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Groups merge key by key; a value inside a group (and `keybindings`) is replaced whole. */
export function mergePatch(current: ConfigValue, patch: ConfigValue): ConfigValue {
  const out: ConfigValue = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    out[k] = k !== "keybindings" && isPlain(cur) && isPlain(v) ? { ...cur, ...v } : v;
  }
  return out;
}

export function changedKeys(prev: ConfigValue, next: ConfigValue): string[] {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  return [...keys].filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k])).sort();
}

/** `--port`, then `KEDALION_PORT`, then `general.port`, then 27610. */
export function resolvePort(opts: { argv?: string[]; env?: Record<string, string | undefined>; config?: ConfigValue }): number {
  const valid = (n: number) => Number.isInteger(n) && n >= 1024 && n <= 65535;
  const argv = opts.argv ?? [];
  const i = argv.indexOf("--port");
  const fromArg = i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith("--port="))?.slice(7);
  for (const raw of [fromArg, opts.env?.KEDALION_PORT]) {
    if (raw !== undefined && raw !== "" && valid(Number(raw))) return Number(raw);
  }
  const general = opts.config?.general;
  const port = isPlain(general) ? general.port : undefined;
  return typeof port === "number" && valid(port) ? port : 27610;
}

interface Token {
  etag: string;
  hash: string;
}

const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createConfigStore(opts: ConfigStoreOptions): ConfigStore {
  const { file } = opts;
  const parse = (json: unknown) => parseConfig(json, opts.schema as never) as ReturnType<typeof parseConfig>;
  const defaults = (): ConfigValue => {
    const r = parse({});
    if (!r.ok) throw new Error(`config schema defaults are invalid: ${r.path}: ${r.message}`);
    return r.value as ConfigValue;
  };

  let current: ConfigValue = defaults();
  let token: Token | undefined;
  let unreadable: string | undefined;
  let tail: Promise<unknown> = Promise.resolve();

  const statEtag = (): string | undefined => {
    try {
      const s = statSync(file);
      return `${s.mtimeMs}-${s.size}`;
    } catch {
      return undefined;
    }
  };

  /** Reads and parses the file. A missing file is the defaults. */
  function readFile(): { value: ConfigValue; token?: Token } | { error: string } {
    let raw: Buffer;
    try {
      raw = readFileSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { value: defaults() };
      return { error: `config.json could not be read: ${file}: ${describe(e)}` };
    }
    const etag = statEtag();
    const t = etag ? { etag, hash: sha(raw) } : undefined;
    let json: unknown;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch (e) {
      return { error: `config.json could not be read: ${file}: ${describe(e)}` };
    }
    const r = parse(json);
    if (!r.ok) {
      return { error: `config.json could not be read: ${file}: ${r.path ? `${r.path}: ` : ""}${r.message}` };
    }
    return { value: r.value as ConfigValue, token: t };
  }

  function load(): ReloadResult {
    const r = readFile();
    if ("error" in r) {
      current = defaults();
      token = undefined;
      unreadable = r.error;
      return { changed: false, error: r.error };
    }
    current = r.value;
    token = r.token;
    unreadable = undefined;
    return { changed: false };
  }

  function reload(): ReloadResult {
    const r = readFile();
    if ("error" in r) {
      unreadable = r.error;
      return { changed: false, error: r.error };
    }
    const changed = JSON.stringify(r.value) !== JSON.stringify(current);
    current = r.value;
    token = r.token;
    unreadable = undefined;
    return { changed };
  }

  /** Re-reads the file when it changed on disk since the last read or write (a touch alone does not count). */
  function syncWithDisk(): void {
    const etag = statEtag();
    if (token === undefined && etag === undefined) return;
    if (token && etag === token.etag) return;
    if (token && etag !== undefined) {
      try {
        if (sha(readFileSync(file)) === token.hash) {
          token = { etag, hash: token.hash };
          return;
        }
      } catch {
        // falls through to the full re-read below
      }
    }
    const r = readFile();
    if ("error" in r) {
      unreadable = r.error;
      throw new AppError("invalid", "configUnreadable", r.error);
    }
    current = r.value;
    token = r.token;
  }

  async function doPatch(patch: ConfigValue, ctx: PatchContext): Promise<ConfigValue> {
    if (unreadable) throw new AppError("invalid", "configUnreadable", unreadable);
    const prev = current;
    syncWithDisk();
    const base = current;
    await opts.check?.(patch, base, ctx);
    const r = parse(mergePatch(base, patch));
    if (!r.ok) {
      throw new AppError("invalid", "badConfig", r.path ? `${r.path}: ${r.message}` : r.message, { path: r.path }, { path: r.path });
    }
    const next = r.value as ConfigValue;
    await opts.writer.write(file, next);
    try {
      const raw = readFileSync(file);
      const etag = statEtag();
      token = etag ? { etag, hash: sha(raw) } : undefined;
    } catch {
      token = undefined;
    }
    current = next;
    opts.onChange?.(next, prev);
    const keys = changedKeys(prev, next);
    if (keys.length > 0) opts.publish?.("config", keys);
    return next;
  }

  return {
    load,
    get: () => current,
    readError: () => unreadable,
    patch(patch, ctx = {}) {
      const run = tail.then(() => doPatch(patch, ctx));
      tail = run.catch(() => {});
      return run;
    },
    reload,
  };
}
