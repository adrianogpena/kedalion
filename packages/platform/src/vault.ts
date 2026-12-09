import { join } from "node:path";
import type { VaultPort } from "@kedalion/core/ports";
import { appHome } from "./paths";
import { readJson, writeJson } from "./json-file";
import { dpapi } from "./win/dpapi";
import { keychain, type Keychain } from "./mac/keychain";

/*
 * Spec (terminal.md § Platform, Vault), quoted:
 * "**Vault**: `get/set/remove/available`; ref `^[\w.:-]{1,200}$` (else throws "secretStore: invalid ref"). Windows:
 * `vault.dat` (DPAPI blobs and the 0600 fallback share this one file; `secrets.json` is only the importer's source)
 * = `{"version":1,"items":{"<ref>":"<base64 DPAPI blob>"}}`, mode 0600 (invalid file quarantined as corrupt);
 * `CryptProtectData` with the UI-forbidden flag, entropy = the bytes `kedalion` (public: same-user processes can
 * decrypt). Operations serialized; file cached after first load; missing ref reads null; an undecryptable blob
 * throws `secretUnreadable` "A stored secret could not be decrypted." (detail = ref); a failing `set` throws
 * `secretsUnavailable` "The secret store is not available.". macOS: `security -i` with `add-generic-password -U
 * -s kedalion -a <ref> -w <hex>` (hex text on stdin, never argv), read with `find-generic-password ... -w` and
 * hex-decode. Linux, or macOS without the CLI: the 0600 file fallback. One store for connection passwords,
 * environment secrets and tokens."
 *
 * Deviation: a missing ref reads `undefined` (not null), the type of `VaultPort.get` in core.
 * In the file fallback the item value is the base64 of the plain UTF-8 text.
 */

/** An expected platform failure; `code` picks the UI text, `detail` carries raw tool output. */
export class PlatformError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "PlatformError";
  }
}

const REF = /^[\w.:-]{1,200}$/;
const unavailable = (detail?: string) => new PlatformError("secretsUnavailable", "The secret store is not available.", detail);

interface VaultFile {
  version: 1;
  items: Record<string, string>;
}

const isVaultFile = (v: unknown): v is VaultFile =>
  typeof v === "object" &&
  v !== null &&
  (v as VaultFile).version === 1 &&
  typeof (v as VaultFile).items === "object" &&
  (v as VaultFile).items !== null &&
  Object.values((v as VaultFile).items).every((s) => typeof s === "string");

export type VaultMode = "dpapi" | "keychain" | "file";

export interface VaultOptions {
  /** Folder of `vault.dat`; default `appHome()`. */
  home?: string;
  platform?: NodeJS.Platform;
  /** Forces the store (tests); default by platform. */
  mode?: VaultMode;
  keychain?: Keychain;
}

export interface Vault extends VaultPort {
  get(ref: string): Promise<string | undefined>;
  set(ref: string, value: string): Promise<void>;
  remove(ref: string): Promise<void>;
  available(): boolean;
  mode: VaultMode;
}

const ENTROPY = Buffer.from("kedalion", "utf8");

export function createVault(opts: VaultOptions = {}): Vault {
  const home = opts.home ?? appHome();
  const platform = opts.platform ?? process.platform;
  const kc = opts.keychain ?? keychain();
  const mode: VaultMode = opts.mode ?? (platform === "win32" ? "dpapi" : platform === "darwin" && kc.available() ? "keychain" : "file");
  const file = join(home, "vault.dat");
  const known = new Map<string, string>();
  let items: Map<string, string> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const locked = <R>(job: () => Promise<R>): Promise<R> => {
    const run = chain.then(job);
    chain = run.catch(() => {});
    return run;
  };

  const checked = (ref: string): string => {
    if (!REF.test(ref)) throw new Error("secretStore: invalid ref");
    return ref;
  };

  async function load(): Promise<Map<string, string>> {
    if (!items) items = new Map(Object.entries((await readJson(file, isVaultFile))?.items ?? {}));
    return items;
  }

  async function commit(next: Map<string, string>): Promise<void> {
    await writeJson(file, { version: 1, items: Object.fromEntries(next) } satisfies VaultFile, { mode: 0o600 });
    items = next;
  }

  const seal = (value: string): string | null => {
    if (mode === "file") return Buffer.from(value, "utf8").toString("base64");
    return dpapi(true, Buffer.from(value, "utf8"), ENTROPY)?.toString("base64") ?? null;
  };
  const unseal = (stored: string): string | null => {
    if (mode === "file") return Buffer.from(stored, "base64").toString("utf8");
    try {
      return dpapi(false, Buffer.from(stored, "base64"), ENTROPY)?.toString("utf8") ?? null;
    } catch {
      return null;
    }
  };

  return {
    mode,
    available: () => (mode === "keychain" ? kc.available() : true),
    values: () => [...known.values()],
    set: (ref, value) =>
      locked(async () => {
        checked(ref);
        if (mode === "keychain") {
          try {
            await kc.set(ref, value);
          } catch (err) {
            throw unavailable((err as Error).message);
          }
        } else {
          let sealed: string | null;
          try {
            sealed = seal(value);
          } catch (err) {
            throw unavailable((err as Error).message);
          }
          if (sealed === null) throw unavailable("CryptProtectData failed");
          try {
            await commit(new Map(await load()).set(ref, sealed));
          } catch (err) {
            throw unavailable((err as Error).message);
          }
        }
        known.set(ref, value);
      }),
    get: (ref) =>
      locked(async () => {
        checked(ref);
        let plain: string | undefined;
        if (mode === "keychain") plain = await kc.get(ref);
        else {
          const stored = (await load()).get(ref);
          if (stored === undefined) return undefined;
          const opened = unseal(stored);
          if (opened === null) throw new PlatformError("secretUnreadable", "A stored secret could not be decrypted.", ref);
          plain = opened;
        }
        if (plain !== undefined) known.set(ref, plain);
        return plain;
      }),
    remove: (ref) =>
      locked(async () => {
        checked(ref);
        known.delete(ref);
        if (mode === "keychain") return kc.remove(ref);
        const all = await load();
        if (!all.has(ref)) return;
        const next = new Map(all);
        next.delete(ref);
        await commit(next);
      }),
  };
}
