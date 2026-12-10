// g8: accounts, account admin, account prefs.
// Spec: agents.md L16-22 (§ Accounts), L244-251 (§ Account admin and prefs), L86-108 (`account_pref` row).
// OLD: kedalion/packages/view-agents/src/server/accounts.ts, account-admin.ts, account-prefs.ts (strict validation only) and tests.
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { AgentAccount } from "../types";

export interface AccountRegistry {
  list(): AgentAccount[];
  markPending(dir: string): void;
  forgetPending(dir: string): void;
}

export function createAccountRegistry(_home: string): AccountRegistry {
  return notImplemented("g8");
}

export function resolveActiveAccount(_accounts: readonly AgentAccount[], _stored: string): AgentAccount | undefined {
  return notImplemented("g8");
}

export function ownerName(_a: AgentAccount): string {
  return notImplemented("g8");
}

export function accountNodeLabel(_a: AgentAccount): string {
  return notImplemented("g8");
}

export type AdminError = "invalidName" | "exists" | "default" | "notFound" | "failed" | "busy";
export interface ShareCounts {
  linked: number;
  unlinked: number;
  skipped: number;
  skippedDevMode: number;
}

export interface AccountAdmin {
  add(name: string, share: string[]): ({ ok: true; id: string } & ShareCounts) | { ok: false; error: AdminError };
  edit(id: string, share?: string[]): ({ ok: true; shared?: string[] } & Partial<ShareCounts>) | { ok: false; error: AdminError };
  remove(id: string): { ok: true; wasActive: boolean } | { ok: false; error: AdminError };
}

export function createAccountAdmin(_deps: {
  home: string;
  registry: AccountRegistry;
  liveSessionOf(accountId: string): boolean;
  activeDir(): string;
  onDeleted(accountId: string, dir: string): void;
}): AccountAdmin {
  return notImplemented("g8");
}

export type PlanKind = "subscription" | "budget" | "both";

export interface AccountPrefsStore {
  get(): Record<string, { planKind?: PlanKind }>;
  put(input: unknown): { ok: true; prefs: Record<string, { planKind?: PlanKind }> } | { ok: false; error: "invalid" };
  drop(accountId: string): void;
}

export function createAccountPrefsStore(_db: Db, _accountIds: () => string[]): AccountPrefsStore {
  return notImplemented("g8");
}
