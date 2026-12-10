import type { AgentStatus } from "../types";

export interface Transition {
  id: string;
  from: AgentStatus;
  to: AgentStatus;
}

/**
 * Transition diff of agents.md § Notifications: per session id against the previous observation. A session seen for the
 * first time, or returning to the list after an absence, is a baseline and never a change.
 */
export function createTransitions(): { diff(rows: readonly { id: string; status: AgentStatus }[]): Transition[] } {
  let prev = new Map<string, AgentStatus>();
  return {
    diff(rows) {
      const next = new Map<string, AgentStatus>();
      const out: Transition[] = [];
      for (const r of rows) {
        const before = prev.get(r.id);
        next.set(r.id, r.status);
        if (before !== undefined && before !== r.status) out.push({ id: r.id, from: before, to: r.status });
      }
      prev = next;
      return out;
    },
  };
}

export type ToastSwitch = "notifyNeedsYou" | "notifyDone" | "notifyError";

export interface StatusToast {
  prefix: "Needs you" | "Done" | "Error";
  switch: ToastSwitch;
}

/** The toast of a status that becomes needs-you, done, error or exited (a failed exit is an Error); other statuses raise none. */
export function statusToast(status: AgentStatus): StatusToast | undefined {
  switch (status) {
    case "needs-you":
      return { prefix: "Needs you", switch: "notifyNeedsYou" };
    case "done":
      return { prefix: "Done", switch: "notifyDone" };
    case "error":
    case "exited":
      return { prefix: "Error", switch: "notifyError" };
    default:
      return undefined;
  }
}

export const sessionLink = (id: string): string => `kedalion://session?id=${encodeURIComponent(id)}`;

export const lastSegment = (path: string | null | undefined): string => {
  const parts = (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] ?? "";
};
