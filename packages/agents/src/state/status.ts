import type { AgentStatus } from "../types";
import type { SessionUserStore } from "./session-user";

const CLEAN_EXIT_CODES: ReadonlySet<number> = new Set([0, 130, 143, 3221225786]);

/** Clean exit = the user stopped it, or exit code 0, 130, 143 or 3221225786 (Windows Ctrl+C). A null code is not clean. */
export function isCleanExit(code: number | null, userStopped = false): boolean {
  return userStopped || (code !== null && CLEAN_EXIT_CODES.has(code));
}

export interface StatusInput {
  /** Base status from the pid file (running, needs-you, idle) or `starting` for a launch with no pid entry yet. */
  raw: AgentStatus;
  /** The session runs somewhere (a pid entry or a launch pty). */
  live: boolean;
  /** Set once the pty ended (any code, null included); undefined while it runs. */
  exitCode?: number | null;
  /** The pty ended because the user stopped it. */
  userStopped?: boolean;
  /** Screen error message of the session (see `detectScreenError`). */
  screenError?: string | null;
  /** Background agents pending: an idle session shows as running. */
  agentsPending?: boolean;
}

export interface StatusTracker {
  evaluate(id: string, input: StatusInput, now: number): AgentStatus;
  acknowledge(id: string): void;
  markUnread(id: string): void;
  since(id: string, status: AgentStatus, fallback: number): number;
  prune(ids: ReadonlySet<string>): void;
}

export function createStatusTracker(deps: { sessionUser: SessionUserStore; now(): number }): StatusTracker {
  const su = deps.sessionUser;
  const prev = new Map<string, AgentStatus>();
  const errored = new Set<string>();
  const dismissed = new Map<string, string>();
  const exitStamped = new Set<string>();
  const shown = new Map<string, AgentStatus>();
  const sinceAt = new Map<string, { status: AgentStatus; at: number }>();

  const offline = (id: string): AgentStatus => {
    prev.delete(id);
    errored.delete(id);
    dismissed.delete(id);
    const row = su.get(id);
    if (row?.doneAt != null && row.doneAt !== row.seen) return "done";
    if (row?.errorAt != null && row.errorAt !== row.seen) return "exited";
    return "stopped";
  };

  return {
    evaluate(id, input, now) {
      const out = ((): AgentStatus => {
        if (input.exitCode === undefined) exitStamped.delete(id);
        else if (!isCleanExit(input.exitCode, input.userStopped)) {
          prev.delete(id);
          errored.delete(id);
          if (!exitStamped.has(id)) {
            exitStamped.add(id);
            su.stampError(id, now);
            su.clearStamps(id, "done");
          }
          return "exited";
        }
        if (input.exitCode !== undefined || !input.live) return offline(id);

        let cur: AgentStatus = input.raw === "running" || input.raw === "needs-you" || input.raw === "starting" ? input.raw : "idle";
        if (cur === "idle" && input.agentsPending) cur = "running";
        const msg = input.screenError ?? undefined;
        const row = su.get(id);
        if (msg === undefined) dismissed.delete(id);
        if (cur === "running") {
          errored.delete(id);
          if (row?.errorAt != null) su.clearStamps(id, "error");
          if (msg !== undefined) dismissed.set(id, msg);
        } else if (msg !== undefined && dismissed.get(id) !== msg && !errored.has(id)) {
          errored.add(id);
          su.stampError(id, now);
        }
        const before = prev.get(id);
        let doneAt = row?.doneAt ?? null;
        if (before === "running" && cur === "idle") {
          su.stampDone(id, now);
          doneAt = now;
        } else if (cur !== "idle" && doneAt !== null) {
          su.clearStamps(id, "done");
          doneAt = null;
        }
        prev.set(id, cur);
        if (errored.has(id)) return "error";
        return cur === "idle" && doneAt !== null && doneAt !== (row?.seen ?? null) ? "done" : cur;
      })();
      shown.set(id, out);
      return out;
    },
    acknowledge(id) {
      const row = su.get(id);
      const stamp = row?.errorAt ?? row?.doneAt ?? null;
      if (stamp !== null) su.setSeen(id, stamp);
    },
    markUnread(id) {
      const s = shown.get(id);
      if (s === "running" || s === "needs-you" || s === "starting") return;
      const row = su.get(id);
      if (row?.errorAt == null && row?.doneAt == null) su.stampDone(id, deps.now());
      else su.setSeen(id, null);
    },
    since(id, status, fallback) {
      const cur = sinceAt.get(id);
      if (cur && cur.status === status) return cur.at;
      const at = cur ? deps.now() : fallback;
      sinceAt.set(id, { status, at });
      return at;
    },
    prune(ids) {
      for (const m of [sinceAt, shown, errored, dismissed, exitStamped] as { keys(): Iterable<string>; delete(k: string): unknown }[]) {
        for (const id of [...m.keys()]) if (!ids.has(id) && !prev.has(id)) m.delete(id);
      }
    },
  };
}
