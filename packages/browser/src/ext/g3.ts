// g3: EventStore with spill, HAR. Spec: browser.md L255-266 (§ EventStore, HAR at L263); lifecycle.md L99 (spill deleted at start).
// Seam (cdp): adds a body-spill option to packages/cdp/src/logs.ts `createNetworkLog` (L298; NetworkLog L260) - no hook exists today.
// OLD: kedalion/packages/view-browser/src/server/har.ts.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g36-browser-service.md (Step 2).
import type { CdpSession, NetworkDetail, NetworkEntry } from "@kedalion/cdp";
import { notImplemented } from "../skeleton";
import type { TabEvents } from "../types";

export interface EventStore {
  attach(tabId: string, session: CdpSession, opts?: { cap?: number }): TabEvents;
  get(tabId: string): TabEvents | undefined;
  drop(tabId: string): void;
  clear(): void;
}

/** Wipes and recreates `dir` (0700, files 0600); spills least-recently-read bodies above `budgetBytes` (default 32 MB per tab). */
export function createEventStore(_opts: { dir: string; budgetBytes?: number }): EventStore {
  return notImplemented("g3");
}

/** HAR 1.2 object (creator Kedalion, version 1). */
export function buildHar(_entries: NetworkEntry[], _details: Map<number, NetworkDetail>): unknown {
  return notImplemented("g3");
}

/** `<dir>/kedalion-<host>-<stamp>.har`, ` (n)` on clash, atomic (.kd-tmp + rename). */
export function writeHar(_opts: { entries: NetworkEntry[]; details: Map<number, NetworkDetail>; host: string; dir: string; now: Date }): Promise<{ path: string; count: number }> {
  return notImplemented("g3");
}
