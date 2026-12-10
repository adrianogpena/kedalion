// g2: tab registry rules (pure, no browser). Spec: browser.md L20-33 (§ Tool mechanics: tab resolution, anonymous, default tab),
// L64-66 (launch end, profile warning), L423-435 (§ From the brief: tab limit, pin lease, closeStale, default tab, caller identity).
// OLD: kedalion/packages/view-browser/src/server/service.ts L287-325, L453-478 (tab limit).
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g36-browser-service.md (Step 4).
import { notImplemented } from "../skeleton";
import type { Caller, OpenedBy, ResolveKind, TabRecord } from "../types";

export interface RegistryOptions {
  maxTabs(): number;
  now(): number;
  isLaunchLive(launchId: string): boolean;
  titleOf(launchId: string): string | undefined;
}
export type OpenPlan = { action: "new" } | { action: "reuse"; id: string };

export interface TabRegistry {
  /** Assigns the next `t<n>` id. */
  add(rec: Omit<TabRecord, "id" | "openedAt" | "lastUsedAt">): TabRecord;
  update(id: string, patch: Partial<Omit<TabRecord, "id">>): TabRecord | undefined;
  remove(id: string): void;
  list(): TabRecord[];
  get(id: string): TabRecord | undefined;
  byTarget(targetId: string): TabRecord | undefined;
  /** Throws unknown_tab / no_tab / invalid_args per spec; touches lastUsedAt. */
  resolve(caller: Caller, tab: string | undefined, kind: ResolveKind, active: string | undefined): TabRecord;
  /** Throws tabs_pinned. */
  planOpen(caller: Caller, opts: { newTab?: boolean; openedBy?: OpenedBy }): OpenPlan;
  /** Throws not_owner / invalid_args (pinned). */
  assertCanClose(caller: Caller, rec: TabRecord, force: boolean): void;
  setPin(caller: Caller, id: string, on: boolean, force: boolean): TabRecord;
  /** Ends the launch's pins; its tabs stay (owner shown `ended: <title>`). */
  launchEnded(launchId: string): void;
  /** Ids with their reason: blank, duplicate of <id>, ended session. */
  stale(active: string | undefined): { id: string; reason: string }[];
  /** `<title>` for a launch owner, `user`, `anonymous`, `ended: <title>`. */
  ownerLabel(rec: TabRecord): string;
  reset(): void;
}

export function createRegistry(_opts: RegistryOptions): TabRegistry {
  return notImplemented("g2");
}
