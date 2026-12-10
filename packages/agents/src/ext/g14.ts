// g14: sidebar tree, trash, Agents projects, session search, skills page.
// Spec: agents.md L252-259 (§ Projects and search), L260-264 (§ Skills page), L265-274 (§ Sidebar tree), L275-279 (§ Trash).
// OLD: kedalion/packages/view-agents/src/server/tree.ts L1-336 (pure model; L337-end old file store, replaced by Db),
// trash.ts, search.ts, skills.ts (parseFrontmatter L9-85, listSkills L86-102, listAgents L103-125; drop the map logic), projects.ts, tests.
import type { Db } from "@kedalion/core";
import { notImplemented } from "../skeleton";
import type { AgentsTree, AgentStatus } from "../types";

export interface TreeSession {
  id: string;
  project: string;
  account: string;
  updatedAt: number;
  pinned: "top" | "bottom" | null;
  status: AgentStatus;
}

export type TreeOp = { op: string; [k: string]: unknown };

export interface TreeStore {
  get(sessions: readonly TreeSession[]): AgentsTree;
  patch(op: TreeOp, sessions: readonly TreeSession[]): { ok: boolean; error?: "invalid" | "noop" | "activeView"; tree: AgentsTree };
  replaceClearedId(project: string, oldId: string, newId: string): void;
}

export function createTreeStore(_deps: { db: Db; uiState: { get(key: string): unknown; put(key: string, value: object): void } }): TreeStore {
  return notImplemented("g14");
}

export interface TrashEntry {
  id: string;
  account: string;
  title: string | null;
  originalPath: string;
  trashedAt: number;
}

export interface Trash {
  trash(input: { id: string; account: string; path: string; title: string | null }, isRunning: (id: string) => boolean): { ok: true; entry: TrashEntry } | { ok: false; error: string };
  restore(id: string, accountDir: (account: string) => string | undefined): { ok: true } | { ok: false; error: "exists" | "gone" | "noAccount" };
  list(): TrashEntry[];
  empty(): { ok: true; count: number };
  purge(retentionDays: number): number;
}

export function createTrash(_deps: { db: Db; home: string; now?: () => number }): Trash {
  return notImplemented("g14");
}

export interface AgentsProjects {
  list(): { key: string; path: string; name: string; position: number }[];
  add(path: string): Promise<{ ok: true } | { ok: false; error: "badProjectPath" }>;
  remove(key: string): boolean;
  suggestions(): Promise<{ path: string; name: string }[]>;
}

export function createAgentsProjects(_deps: { db: Db; coreProjects(): Promise<{ name: string; path: string }[]> }): AgentsProjects {
  return notImplemented("g14");
}

export function searchSessions(_files: readonly { sessionId: string; path: string }[], _q: string, _signal: AbortSignal): AsyncGenerator<{ sessionId: string; snippet: string }> {
  return notImplemented("g14");
}

export function listSkillsPage(_configDir: string, _folder?: string): Promise<unknown[]> {
  return notImplemented("g14");
}
