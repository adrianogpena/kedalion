import type { Db } from "@kedalion/core";
import type { TrackedPr } from "../ext/g8";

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
export const AUTO_MOVE_RULES: readonly AutoMoveRule[] = ["openPr", "readyToMerge", "merged"];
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
export type { Db };

export const TICKET_LIMITS = { tickets: 300, description: 5000, links: 50, aliases: 50, notes: 200_000, rules: 10, ignored: 500 } as const;
