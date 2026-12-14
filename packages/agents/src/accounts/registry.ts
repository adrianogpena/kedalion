import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAccount } from "../types";

export interface AccountRegistry {
  list(): AgentAccount[];
  markPending(dir: string): void;
  forgetPending(dir: string): void;
}

function readEmail(file: string): string | null {
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as { oauthAccount?: { emailAddress?: unknown } };
    const email = json?.oauthAccount?.emailAddress;
    return typeof email === "string" && email.trim() ? email.trim() : null;
  } catch {
    return null;
  }
}

export const normDir = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** The default account `<home>/.claude` first, then `<home>/.claude-*` with a login email (or pending), sorted by folder name. */
export function createAccountRegistry(home: string): AccountRegistry {
  const known = new Map<string, string>();
  const pending = new Set<string>();
  return {
    list() {
      const def = join(home, ".claude");
      const defEmail = readEmail(join(def, ".claude.json")) ?? readEmail(join(home, ".claude.json")) ?? known.get(def) ?? null;
      const out: AgentAccount[] = [{ id: ".claude", dir: def, label: defEmail ?? ".claude", email: defEmail, isDefault: true, pending: false, ...(existsSync(def) ? {} : { missing: true }) }];
      let names: string[] = [];
      try {
        names = readdirSync(home, { withFileTypes: true })
          .filter((e) => e.isDirectory() && e.name.startsWith(".claude-"))
          .map((e) => e.name)
          .sort();
      } catch {
        /* home unreadable */
      }
      for (const name of names) {
        const dir = join(home, name);
        const email = readEmail(join(dir, ".claude.json")) ?? known.get(dir) ?? null;
        if (email) out.push({ id: name, dir, label: email, email, isDefault: false, pending: false });
        else if (pending.has(normDir(dir))) out.push({ id: name, dir, label: name, email: null, isDefault: false, pending: true });
      }
      for (const a of out) if (a.email) known.set(a.dir, a.email);
      return out;
    },
    markPending: (dir) => void pending.add(normDir(dir)),
    forgetPending: (dir) => void pending.delete(normDir(dir)),
  };
}

/** The account whose dir equals `stored` (case-insensitive, slashes normalised), else default, else first; "" = default. */
export function resolveActiveAccount(accounts: readonly AgentAccount[], stored: string): AgentAccount | undefined {
  const match = stored ? accounts.find((a) => normDir(a.dir) === normDir(stored)) : undefined;
  return match ?? accounts.find((a) => a.isDefault) ?? accounts[0];
}

/** Email before `@`, else the id. */
export const ownerName = (a: AgentAccount): string => (a.email ? a.email.split("@")[0]! : a.id);

/** Split-project node label: email, else `default` (default account) or the id. */
export const accountNodeLabel = (a: AgentAccount): string => a.email ?? (a.isDefault ? "default" : a.id);
