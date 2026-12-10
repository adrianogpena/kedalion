import type { Db } from "@kedalion/core";

export type PlanKind = "subscription" | "budget" | "both";
export type AccountPrefsMap = Record<string, { planKind?: PlanKind }>;

export interface AccountPrefsStore {
  get(): AccountPrefsMap;
  put(input: unknown): { ok: true; prefs: AccountPrefsMap } | { ok: false; error: "invalid" };
  drop(accountId: string): void;
}

const KINDS: readonly string[] = ["subscription", "budget", "both"];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function validate(input: unknown, known: readonly string[]): AccountPrefsMap | undefined {
  if (!isRecord(input)) return undefined;
  const out: AccountPrefsMap = {};
  for (const [id, raw] of Object.entries(input)) {
    if (!known.includes(id)) return undefined;
    if (!isRecord(raw) || Object.keys(raw).some((k) => k !== "planKind")) return undefined;
    if (raw.planKind === undefined) continue;
    if (typeof raw.planKind !== "string" || !KINDS.includes(raw.planKind)) return undefined;
    out[id] = { planKind: raw.planKind as PlanKind };
  }
  return out;
}

export function createAccountPrefsStore(db: Db, accountIds: () => string[]): AccountPrefsStore {
  const get = (): AccountPrefsMap => {
    const out: AccountPrefsMap = {};
    for (const r of db.all<{ account: string; plan_kind: string | null }>("SELECT account, plan_kind FROM account_pref ORDER BY account")) {
      if (r.plan_kind && KINDS.includes(r.plan_kind)) out[r.account] = { planKind: r.plan_kind as PlanKind };
    }
    return out;
  };
  return {
    get,
    put(input) {
      const next = validate(input, accountIds());
      if (!next) return { ok: false, error: "invalid" };
      db.transaction(() => {
        db.run("DELETE FROM account_pref");
        for (const [id, p] of Object.entries(next)) db.run("INSERT INTO account_pref(account, plan_kind) VALUES (?, ?)", [id, p.planKind ?? null]);
      });
      return { ok: true, prefs: next };
    },
    drop(accountId) {
      db.run("DELETE FROM account_pref WHERE account = ?", [accountId]);
    },
  };
}
