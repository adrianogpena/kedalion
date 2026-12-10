// g4: launch glue: profile lock, stale browsers, executable, death counter, saved tabs, download names.
// Spec: browser.md L277-281 (§ Downloads and save folders), L282-298 (§ Launch and lifetime: executable L286, death L293, lock L294,
// profile size L295); lifecycle.md L88, L99, L102 (runtime_state mirror, death).
// Real deps: platform/process.ts `processAlive(pid)` :61, `processStartTime(pid)` :71, `findProcessesByCommandLine(sub)` :79, `killTree(pid)` :27;
// platform/browser-launch.ts:115 `findCdpBrowser(setting, deps?) -> {exe, argvBase} | null`; core approvals.ts:26 `approvalKey.browserExecutable(path)`;
// core runtime_state (core/src/migrations/core-1.ts:22). OLD: kedalion/packages/view-browser/src/server/service.ts L185-203, L340-433, L652-666.
// Design input: plans/_archive/kedalion-redesign-p2-orch-superseded/g36-browser-service.md (Steps 3, 5: saved tabs, downloads).
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { OpenedBy } from "../types";

export interface LockDeps {
  pid: number;
  now(): number;
  processAlive(pid: number): boolean;
  processStartTime(pid: number): Promise<number | null> | number | null;
}
/** `<profile>/kedalion.lock` {pid, startedAt}; throws browser_unavailable when another live Kedalion owns it. */
export function acquireLock(_profile: string, _deps: LockDeps): Promise<void> {
  return notImplemented("g4");
}
export function releaseLock(_profile: string): void {
  return notImplemented("g4");
}
/** Closes browsers left with `--user-data-dir=<profile>` (owner gone); returns how many were killed. */
export function killStaleBrowsers(_profile: string, _deps: { find(sub: string): Promise<{ pid: number }[]> | { pid: number }[]; kill(pid: number): Promise<void> }): Promise<number> {
  return notImplemented("g4");
}
/** Executable from the setting (approved) or Edge/Chrome; throws browser_unavailable "No Edge or Chrome browser found". */
export function resolveExecutable(_setting: string, _isApproved: (key: string) => boolean): { exe: string; argvBase: string[] } {
  return notImplemented("g4");
}
/** 3 deaths within 60 s -> `giveUp` true. */
export function createDeathCounter(_now: () => number): { died(): { giveUp: boolean }; reset(): void } {
  return notImplemented("g4");
}

export interface SavedTab {
  url: string;
  owner: string;
  pinned: string | null;
  openedBy: OpenedBy;
}
/** runtime_state key `browser.tabs` {tabs, active}; debounced 300 ms; `clear()` on a clean stop. */
export function createSavedTabs(_db: Db, _opts?: { debounceMs?: number }): {
  schedule(state: { tabs: SavedTab[]; active: number }): void;
  flush(): void;
  load(): { tabs: SavedTab[]; active: number } | undefined;
  clear(): void;
} {
  return notImplemented("g4");
}

/** Sanitised file name (`_` for forbidden chars, GUID for `.`/`..`/empty). */
export function sanitiseFileName(_name: string): string {
  return notImplemented("g4");
}
/** `<dir>/<name>` with ` (n)` before the extension on a clash; never outside `dir`. */
export function uniquePath(_dir: string, _name: string): string {
  return notImplemented("g4");
}
