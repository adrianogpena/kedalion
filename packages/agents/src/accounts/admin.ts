import { lstatSync, mkdirSync, readdirSync, existsSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { normDir, type AccountRegistry } from "./registry";

export type AdminError = "invalidName" | "exists" | "default" | "notFound" | "failed" | "busy";
export interface ShareCounts {
  linked: number;
  unlinked: number;
  skipped: number;
  skippedDevMode: number;
}

export const SHARE_ENTRIES = ["skills", "agents", "commands", "CLAUDE.md", "settings.json", "plugins", "projects"] as const;

export interface AccountAdmin {
  add(name: string, share: string[]): ({ ok: true; id: string } & ShareCounts) | { ok: false; error: AdminError };
  edit(id: string, share?: string[]): ({ ok: true; shared?: string[] } & Partial<ShareCounts>) | { ok: false; error: AdminError };
  remove(id: string): { ok: true; wasActive: boolean } | { ok: false; error: AdminError };
}

export interface AccountAdminDeps {
  home: string;
  registry: AccountRegistry;
  liveSessionOf(accountId: string): boolean;
  activeDir(): string;
  onDeleted(accountId: string, dir: string): void;
  /** Injected for tests; defaults to `node:fs` symlinkSync. */
  symlink?: (target: string, path: string, type: "junction" | "file") => void;
}

const DEFAULT_FOLDER = ".claude";

export function normalizeName(raw: string): string | undefined {
  let n = raw.trim().replace(/^\.+/, "");
  if (n.toLowerCase().startsWith("claude-")) n = n.slice("claude-".length);
  if (!n || !/^[A-Za-z0-9._-]+$/.test(n) || n.includes("..")) return undefined;
  return `.claude-${n}`;
}

const isAccountFolder = (f: string) => normalizeName(f) === f;
const lstatOf = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
};
const isLink = (p: string) => !!lstatOf(p)?.isSymbolicLink();

function removeLink(p: string) {
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}

function removeLinks(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatOf(p);
    if (st?.isSymbolicLink()) removeLink(p);
    else if (st?.isDirectory()) removeLinks(p);
  }
}

const shareList = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && (SHARE_ENTRIES as readonly string[]).includes(x)))] : []);
const emptyCounts = (): ShareCounts => ({ linked: 0, unlinked: 0, skipped: 0, skippedDevMode: 0 });

export function createAccountAdmin(deps: AccountAdminDeps): AccountAdmin {
  const { home, registry } = deps;
  const symlink = deps.symlink ?? ((t, p, type) => symlinkSync(t, p, type));

  function linkEntry(dir: string, entry: string, r: ShareCounts) {
    const target = join(home, DEFAULT_FOLDER, entry);
    const path = join(dir, entry);
    if (!existsSync(target) || lstatOf(path)) return void r.skipped++;
    if (statSync(target).isDirectory()) {
      symlink(target, path, "junction");
      r.linked++;
      return;
    }
    try {
      symlink(target, path, "file");
      r.linked++;
    } catch {
      r.skippedDevMode++;
    }
  }

  function apply(dir: string, share: string[]): ShareCounts {
    const r = emptyCounts();
    for (const entry of SHARE_ENTRIES) {
      const path = join(dir, entry);
      const wanted = share.includes(entry);
      try {
        if (isLink(path)) {
          if (!wanted) {
            removeLink(path);
            r.unlinked++;
          }
        } else if (wanted) linkEntry(dir, entry, r);
      } catch {
        r.skipped++;
      }
    }
    return r;
  }

  const folderError = (id: string): AdminError | undefined => (id === DEFAULT_FOLDER ? "default" : isAccountFolder(id) ? undefined : "invalidName");

  return {
    add(name, share) {
      const id = normalizeName(name);
      if (!id) return { ok: false, error: "invalidName" };
      const dir = join(home, id);
      const st = lstatOf(dir);
      if (st) {
        if (!st.isDirectory() || registry.list().some((a) => a.id === id)) return { ok: false, error: "exists" };
      } else {
        try {
          mkdirSync(dir);
        } catch {
          return { ok: false, error: "failed" };
        }
      }
      registry.markPending(dir);
      return { ok: true, id, ...apply(dir, shareList(share)) };
    },
    edit(id, share) {
      const err = folderError(id);
      if (err) return { ok: false, error: err };
      const dir = join(home, id);
      if (!lstatOf(dir)?.isDirectory()) return { ok: false, error: "notFound" };
      if (share === undefined) return { ok: true, shared: SHARE_ENTRIES.filter((e) => isLink(join(dir, e))) };
      return { ok: true, ...apply(dir, shareList(share)) };
    },
    remove(id) {
      const err = folderError(id);
      if (err) return { ok: false, error: err };
      const dir = join(home, id);
      const st = lstatOf(dir);
      if (!st) return { ok: false, error: "notFound" };
      if (deps.liveSessionOf(id)) return { ok: false, error: "busy" };
      const wasActive = normDir(deps.activeDir()) === normDir(dir);
      try {
        if (st.isSymbolicLink()) removeLink(dir);
        else {
          removeLinks(dir);
          rmSync(dir, { recursive: true, force: true });
        }
      } catch {
        return { ok: false, error: "failed" };
      }
      registry.forgetPending(dir);
      deps.onDeleted(id, dir);
      return { ok: true, wasActive };
    },
  };
}
