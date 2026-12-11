// g10: Tickets rules and store. Spec: dashboard.md L145-162, L164, L269. OLD: kedalion/packages/view-grid/src/panels/tickets/{types,model,linker,auto-move,drift}.ts,
// server.ts L154-203 (store parse). Code goes in ../tickets/.
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { PanelField } from "../types";
import type { TrackedPr } from "./g8";

export interface Ticket {
  id: string;
  key: string;
  description: string;
  reference?: string;
  status: string;
  autoMove: boolean | null;
  podLinks: string[];
  aliases: string[];
  notes?: string;
  order: number;
  movedAt?: number;
  autoMovedAt?: number;
  jiraMuted?: string;
}
export type AutoMoveRule = "openPr" | "readyToMerge" | "merged";
export interface TicketBoard {
  tickets: Ticket[];
  autoMoveMemory: Record<string, AutoMoveRule[]>;
  ignored: string[];
}
/** The pod fields the linker reads (a subset of `Pod` of g13). */
export interface LinkPod {
  context: string;
  namespace: string;
  name: string;
  healthy: boolean;
}
export type Stage = "ok" | "warn" | "fail" | "pending" | "none";
export interface TicketLink {
  prs: TrackedPr[];
  autoPods: LinkPod[];
  manualPods: LinkPod[];
  branches: string[];
  stages: { branch: Stage; pr: Stage; pods: Stage };
}
export interface Unlinked {
  key: string;
  scopes: string[];
  prs: TrackedPr[];
  pods: LinkPod[];
}
export interface TicketStore {
  read(): TicketBoard;
  /** Reads, runs `fn` (which may change the board and throw) and writes, all in one transaction; nothing is written when the board did not change. */
  update<T>(fn: (board: TicketBoard) => T): T;
}

export const TICKET_LIMITS = { tickets: 300, description: 5000, links: 50, aliases: 50, notes: 200_000, rules: 10, ignored: 500 } as const;

export function createTicketStore(_db: Db): TicketStore {
  return notImplemented("g10");
}
/** Keys and aliases of every ticket, upper-cased; undefined when the board cannot be read. */
export function boardKeys(_db: Db): Set<string> | undefined {
  return notImplemented("g10");
}
/** `<context>/<namespace>/<workload>`. */
export function podId(_p: Pick<LinkPod, "context" | "namespace" | "name">): string {
  return notImplemented("g10");
}
/** Links by ticket id. `unlinked` excludes ignored and review-only keys; `unlinkedKeys` is every unlinked key (for pruning `ignored`). */
export function linkTickets(
  _board: TicketBoard,
  _prs: readonly TrackedPr[],
  _pods: readonly LinkPod[],
  _pattern: string,
): { links: Record<string, TicketLink>; unlinked: Unlinked[]; unlinkedKeys: string[] } {
  return notImplemented("g10");
}
/** Applies auto-move and its memory to `board` in place; true when something changed. */
export function applyAutoMove(
  _board: TicketBoard,
  _links: Record<string, TicketLink>,
  _opts: { columns: readonly string[]; targets: Record<AutoMoveRule, string>; readyLabel: readonly string[]; autoMove: boolean; now: number },
): boolean {
  return notImplemented("g10");
}
/** Moves a ticket to `index` of a column (`Infinity` = last); sets `movedAt` on a column change. */
export function moveTicket(_board: TicketBoard, _id: string, _status: string, _index: number, _now: number): void {
  return notImplemented("g10");
}
/** Drift flag of L162; undefined when there is none or it is muted is told by `muted`. */
export function jiraDrift(
  _ticket: Ticket,
  _jiraStatus: string | undefined,
  _columns: readonly string[],
  _statusMap: Record<string, string>,
): { expected: string; direction: "ahead" | "behind"; muted: boolean } | undefined {
  return notImplemented("g10");
}
/** Config fields of the `tickets` kind (L147). */
export function ticketFields(): PanelField[] {
  return notImplemented("g10");
}
