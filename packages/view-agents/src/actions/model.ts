import type { AgentSessionView, PrepareReply } from "@kedalion/contract/agents";
import { agentsActionsStrings as S } from "@kedalion/strings";

export interface ActionMenuItem {
  id: string;
  label: string;
  run(): void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

export type PreparedLaunch = Extract<PrepareReply, { ok: true }>;

/** What every action resolves with. `prepared` carries a launch the pane host opens in a terminal. */
export interface ActionResult {
  ok: boolean;
  message?: string;
  prepared?: PreparedLaunch;
}

export const NODE_SEP = "\u0000";

export type RowTarget = { kind: "session"; id: string } | { kind: "project"; node: string; key: string; account?: string } | { kind: "folder"; id: string };

/** A row id of the tree: a session id, `project:<node key>` or `folder:<id>`. */
export function parseRowId(id: string): RowTarget {
  if (id.startsWith("project:")) {
    const node = id.slice("project:".length);
    const [key = node, account] = node.split(NODE_SEP);
    return account === undefined ? { kind: "project", node, key } : { kind: "project", node, key, account };
  }
  if (id.startsWith("folder:")) return { kind: "folder", id: id.slice("folder:".length) };
  return { kind: "session", id };
}

export const isHanging = (s: AgentSessionView): boolean => s.hanging === true;

/** Live here (not external) with status running or needs-you, or a background shell. */
export const isWorking = (s: AgentSessionView): boolean => s.live && !s.external && (s.status === "running" || s.status === "needs-you" || s.shellOnly);

/** Window event after the project list changed here, so the sidebar and the empty pane reload it. */
export const PROJECTS_CHANGED = "ag-projects-changed";

/** No Claude config folder: the server lists the default account alone, marked `missing`. */
export const noAccounts = (accounts: readonly object[]): boolean => accounts.every((a) => (a as { missing?: boolean }).missing === true);

/** A new session has no prompt and no title yet: nothing was ever written to a transcript. */
export const noTranscript = (s: AgentSessionView): boolean => s.hasTranscript === false || (s.hasTranscript === undefined && !s.title && !s.firstPrompt);

/** Done, exited without a process, or an error not yet seen. */
export const isUnseen = (s: AgentSessionView): boolean => s.status === "done" || (s.status === "exited" && !s.live) || (s.status === "error" && s.seen !== true);

export const isBusy = (s: AgentSessionView): boolean => s.status === "running" || s.status === "needs-you" || s.status === "starting";

export const nextPin = (p: AgentSessionView["pinned"]): AgentSessionView["pinned"] => (p === null ? "top" : p === "top" ? "bottom" : null);

export interface ArchivePlan {
  ok: Array<{ s: AgentSessionView; stop: boolean }>;
  working: number;
}

/** Batch archive split: sessions to flip (`stop` = stop it first) and how many are skipped as working or without transcript. */
export function partitionArchive(list: readonly AgentSessionView[], unarchive: boolean): ArchivePlan {
  const ok: ArchivePlan["ok"] = [];
  let working = 0;
  for (const s of list) {
    if (!unarchive && (isWorking(s) || noTranscript(s))) {
      working++;
      continue;
    }
    ok.push({ s, stop: !unarchive && s.live && !s.external });
  }
  return { ok, working };
}

export function archiveMessage(done: number, skipped: number, unarchive: boolean): string {
  const word = unarchive ? S.unarchived : S.archived;
  if (done === 0) return skipped ? S.archivedNothingWorking(word, skipped) : unarchive ? S.unarchiveNothing : S.archiveNothing;
  return skipped ? S.archivedSkipped(word, done, skipped) : S.archivedN(word, done);
}

export function stopMessage(stopped: number, skipped: number): string {
  if (stopped === 0) return S.stopNone;
  return skipped ? S.stoppedSkipped(stopped, skipped) : S.stopped(stopped);
}

export function deleteMessage(done: number, skipped: number): string {
  if (done === 0) return skipped ? S.deleteNothingSkipped(skipped) : S.deleteNothing;
  return skipped ? S.deletedSkipped(done, skipped) : S.deleted(done);
}

/** Compact age: 45s, 12m, 3h, 2d. */
export function trashAge(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function restoreRefusal(error: string): string {
  if (error === "gone") return S.trashGone;
  if (error === "exists") return S.trashExists;
  if (error === "noAccount") return S.trashNoAccount;
  return S.actionFailed;
}
