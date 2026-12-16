// Shared types of the agents family (skeleton, P2b-1). Node-free. Fillers never edit this file:
// a needed change is a `blocked` finding naming it. Spec: ~/.library/projects/kedalion/redesign/agents.md.

/** agents.md § Status machine L56-71. */
export type AgentStatus = "running" | "needs-you" | "done" | "idle" | "starting" | "error" | "exited" | "stopped";

/** agents.md § Accounts L16-22, accounts.list shape § Account admin L244-251. */
export interface AgentAccount {
  id: string;
  dir: string;
  label: string;
  email: string | null;
  isDefault: boolean;
  pending: boolean;
  /** Default account only: there is no config folder at all. */
  missing?: boolean;
}

/** agents.md § Tables L86-108: `session_user` (main-written), camelCase. */
export interface SessionUserRow {
  id: string;
  pinned: "top" | "bottom" | null;
  name: string | null;
  archived: number | null;
  seen: number | null;
  doneAt: number | null;
  errorAt: number | null;
  snapshot: SessionSnapshot | null;
}

export interface SessionSnapshot {
  title: string | null;
  firstPrompt: string | null;
  project: string | null;
  cwd: string | null;
}

/** agents.md § Tables: `launch` (main-written when the pty starts). */
export interface LaunchRow {
  id: string;
  account: string;
  claudeSessionId: string;
  cwd: string;
  pid: number | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
}

/** agents.md § Tables L93: `session` cache row (Worker-written; no status column). */
export interface SessionRow {
  id: string;
  account: string;
  path: string;
  size: number;
  mtime: number;
  offset: number;
  title: string | null;
  customTitle: string | null;
  aiTitle: string | null;
  firstPrompt: string | null;
  /** First 5 typed prompts. */
  promptKeys: string[];
  cwd: string | null;
  gitBranch: string | null;
  project: string | null;
  model: string | null;
  tokens: number | null;
  agentsPending: number | null;
  cacheState: CacheState | null;
}

export interface CacheState {
  lastRequestAt: number;
  ttlMs: number;
}

/** agents.md § Pid files and outside sessions L49-55. */
export interface PidEntry {
  pid: number;
  sessionId: string;
  cwd: string | null;
  procStart: string | null;
  rawStatus: string | null;
  account: string;
  file: string;
  /** `<pid>.*.key` companions, removed with a stale entry. */
  keyFiles: string[];
}

/** agents.md § Hooks and approvals L116-123. */
export type HookKey = "onRunning" | "onWaiting" | "onDone" | "onError";

export interface HookEvent {
  claudeSessionId: string;
  /** '' for an outside session. */
  launchId: string;
  status: AgentStatus;
  label: string;
  project: string;
  cwd: string;
}

/** Toast raised by the usage checks (agents.md § Usage, pricing, limits; § Budgets). */
export interface UsageToast {
  title: string;
  body: string;
  kind: "limit" | "budget" | "pace";
}

/** Latest statusline reading of a session (agents.md § Statusline wrapper L135-147). */
export interface Latest {
  account: string;
  claudeSessionId: string;
  model: string | null;
  effort: string | null;
  version: string | null;
  contextPercent: number | null;
  /** Context window size of the model as the statusline reported it. */
  contextWindow: number | null;
  startupContextPercent: number | null;
  ts: number;
}

/** Settings snapshot main posts to the Worker (agents.md L165). Budgets etc. stay `unknown[]` rows here; g11 types them. */
export interface UsageSnapshot {
  thresholds: {
    context: { warn: number; crit: number };
    fiveHour: { warn: number; crit: number };
    sevenDay: { warn: number; crit: number };
  };
  currency: string;
  fallbackRate: number | null;
  budgets: unknown[];
  calibrations: unknown[];
  otherUsage: unknown[];
  planKinds: Record<string, "subscription" | "budget" | "both" | undefined>;
  accounts: { id: string; label: string; email: string | null }[];
}

/** Indexer Worker protocol (agents.md § Refresh loop L213-225, lifecycle.md § Writers L104-118, § Indexer Worker failure L132-135). */
export type MainToWorker =
  | { type: "init"; dbFile: string; home: string; accounts: { id: string; dir: string }[] }
  | { type: "snapshot"; snapshot: UsageSnapshot }
  | { type: "limitSample"; account: string; ts: number; samples: { window: "5h" | "7d"; percent: number; resetsAt: number | null }[]; email: string | null }
  | { type: "scan"; quick: boolean }
  | { type: "reconcile" }
  | { type: "flush" }
  | { type: "backup" }
  | { type: "stop" };

export type WorkerToMain =
  | { type: "ready" }
  | { type: "scanComplete" }
  | { type: "changed"; topic: "sessions" | "usage" | "timesheet" }
  | { type: "toast"; toast: UsageToast }
  | { type: "launchMap"; launchId: string; sessionId: string; account: string }
  | { type: "tailFacts"; sessionId: string; agentsPending: number | null; cacheState: CacheState | null; title: string | null }
  | { type: "statusline"; latest: Latest[] }
  | { type: "backupDone"; id: string }
  | { type: "flushed" }
  | { type: "error"; message: string };

/** Sidebar tree (agents.md § Sidebar tree L265-274). */
export interface AgentsTree {
  folders: { id: string; name: string; items: string[] }[];
  topOrder: string[];
  sessionOrder: Record<string, string[]>;
  collapsed: Record<string, boolean>;
  sort: "manual" | "recent" | "actionable";
  view: "normal" | "active";
}

/** One `agents.sessions` row (agents.md § Refresh loop, topics and routes L213-225). */
export interface AgentSessionView {
  id: string;
  account: string;
  project: string | null;
  cwd: string | null;
  gitBranch: string | null;
  name: string | null;
  title: string | null;
  firstPrompt: string | null;
  displayName: string;
  updatedAt: number;
  pinned: "top" | "bottom" | null;
  archived: boolean;
  status: AgentStatus;
  statusSince: number;
  live: boolean;
  external: boolean;
  shellOnly: boolean;
  errorMessage: string | null;
  contextPercent: number | null;
  contextWindow: number | null;
  startupContextPercent: number | null;
  model: string | null;
  effort: string | null;
  version: string | null;
  launchId: string | null;
  [extra: string]: unknown;
}
