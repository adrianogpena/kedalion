// g8: accounts, account admin, account prefs. Code in src/accounts/.
export { createAccountRegistry, resolveActiveAccount, ownerName, accountNodeLabel } from "../accounts/registry";
export type { AccountRegistry } from "../accounts/registry";
export { createAccountAdmin, normalizeName, SHARE_ENTRIES } from "../accounts/admin";
export type { AdminError, ShareCounts, AccountAdmin, AccountAdminDeps } from "../accounts/admin";
export { createAccountPrefsStore } from "../accounts/prefs";
export type { PlanKind, AccountPrefsStore, AccountPrefsMap } from "../accounts/prefs";
