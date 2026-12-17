// Node-free wire types of the agents module (topics and `agents.*` routes). Subpath module, not in the barrel:
// `import type { ... } from "@kedalion/contract/agents"`. The server types in packages/agents are checked
// against these in packages/agents/test/routes/contract-types.test.ts. Spec: agents.md § Refresh loop, topics
// and routes, § Actions, § Account admin, § Projects and search, § Skills page, § Sidebar tree.

/** agents.md § Status machine. */
export type AgentStatus = "running" | "needs-you" | "done" | "idle" | "starting" | "error" | "exited" | "stopped";

export interface AgentAccount {
  id: string;
  dir: string;
  label: string;
  email: string | null;
  isDefault: boolean;
  pending: boolean;
}

/** One `agents.sessions` row. Extra server fields stay readable as `unknown`. */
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
  /** Context window size in tokens; null for a non-Claude model. */
  contextWindow?: number | null;
  startupContextPercent: number | null;
  model: string | null;
  effort: string | null;
  version: string | null;
  launchId: string | null;
  [extra: string]: unknown;
}

/** Sidebar tree (`agents.tree.get`, `tree` of a patch reply). `collapsed` keys: `folder:<id>`, `project:<node key>`. */
export interface AgentsTree {
  folders: { id: string; name: string; items: string[] }[];
  topOrder: string[];
  sessionOrder: Record<string, string[]>;
  collapsed: Record<string, boolean>;
  sort: "manual" | "recent" | "actionable";
  view: "normal" | "active";
}

export type AgentsTreePatch =
  | { op: "collapse"; key: string; collapsed: boolean }
  | { op: "sort"; value: AgentsTree["sort"] }
  | { op: "view"; value: AgentsTree["view"] }
  | { op: "move"; kind: "folder" | "project" | "session"; id: string; dir: -1 | 1; displayed: string[] }
  | { op: "freeze"; node: string; ids: string[] }
  | { op: "newSession"; project: string; id: string }
  | { op: "folderCreate"; name: string }
  | { op: "folderRename"; id: string; name: string }
  | { op: "folderDelete"; id: string }
  | { op: "moveToFolder"; keys: string[]; folder?: string };

export interface AgentsTreePatchReply {
  ok: boolean;
  error?: "invalid" | "noop" | "activeView";
  tree: AgentsTree;
}

/** `agents.git` value per cwd (null = not a repository or unavailable). */
export interface GitBadge {
  branch: string | null;
  ahead: number;
  behind: number;
  dirty: number;
}

export type PlanKind = "subscription" | "budget" | "both";
export type AccountPrefs = { planKind?: PlanKind };
/** `agents.accountPrefs` topic and `accounts.prefs.get` reply. */
export type AccountPrefsMap = Record<string, AccountPrefs>;

export interface Totals {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  usd: number;
}

export interface RateLimit {
  percent: number;
  /** Epoch ms, null when the sample had none. */
  resetsAt: number | null;
}

export interface AccountLimits {
  fiveHour?: RateLimit;
  sevenDay?: RateLimit;
}

export type BudgetPeriod = "day" | "week" | "month";

export interface BudgetRow {
  id: string;
  account: string;
  project: string | null;
  amount: number;
  currency: string;
  period: BudgetPeriod;
  resetDay: number;
  warnAt: number;
  critAt: number;
}

export interface BudgetView extends BudgetRow {
  spent: number | null;
  percent: number | null;
  daysLeft: number;
  projection: number | null;
  perDayToStay: number | null;
  noRate: boolean;
  cycleStart: string;
  cycleEnd: string;
}

export interface CalibrationRow {
  account: string;
  effectiveFrom: string;
  factor: number;
}

export interface OtherUsageRow {
  account: string;
  effectiveFrom: string;
  amount: number;
  currency: string;
}

export interface AccountUsage {
  id: string;
  label: string;
  planKind: PlanKind;
  detectedPlanKind: "subscription" | "budget" | null;
  limits: AccountLimits;
  latest: {
    model: string | null;
    effort: string | null;
    version: string | null;
    contextPercent: number | null;
    startupContextPercent: number | null;
    cacheState: unknown;
    ageMs: number;
  } | null;
  summary: { today: Totals; last7: Totals; last30: Totals };
}

/** `agents.usage` topic (shape of `buildUsage` in packages/agents/src/usage/usage-object.ts). */
export interface AgentsUsage {
  display: { currency: string; rate: number | null; noRate: boolean };
  accounts: AccountUsage[];
  totals: { today: Totals; last7: Totals; last30: Totals };
  daily: { day: string; usd: number }[];
  burnPerHour: number;
  top: {
    sessions: { account: string; session: string; project: string; usd: number }[];
    projects: { key: string; label: string; usd: number }[];
    models: { model: string; usd: number }[];
  };
  spend: { day: number; month: number; byProject: Record<string, { day: number; month: number }> };
  accountCost: Record<string, { today: number; yesterday: number }>;
  budgets: BudgetView[];
  calibration: CalibrationRow[];
  otherUsage: OtherUsageRow[];
  unpriced: { tokens: number; models: string[] };
}

export interface TrashEntry {
  id: string;
  account: string;
  title: string | null;
  originalPath: string;
  trashedAt: number;
}

export type SkillState = "on" | "name-only" | "user-invocable-only" | "off";

/** One row of the Skills page (`agents.skills`). */
export interface SkillEntry {
  name: string;
  kind: "skill" | "agent";
  description: string;
  state: SkillState | null;
  source: "global" | "project";
  details: { file: string; modified: number; fields: Record<string, string> };
}

export type TraceArea = "you" | "model" | "memory" | "files" | "shell" | "web" | "browser" | "mcp" | "agents" | "skills";

export interface ShellFile {
  op: "write" | "edit" | "delete" | "move-from" | "move-to" | "restore";
  path: string;
}

export interface Edit {
  old: string;
  new: string;
}

export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface StepSubagent {
  type?: string;
  description?: string;
  model?: string;
  prompt?: string;
  background?: boolean;
  agentId?: string;
  result?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
  workflow?: { name?: string; phases?: string[]; runId?: string };
}

export interface Notice {
  toolUseId: string;
  status?: string;
  summary?: string;
  result?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type TraceStep = {
  kind: "user" | "assistant" | "tool" | "thinking";
  label: string;
  detail: string;
  ts?: number;
  sidechain?: boolean;
  source?: "skill" | "agent" | "task" | "system" | "shell";
  marker?: "interrupt" | "denied" | "continued";
  area?: TraceArea;
  notice?: Notice;
  tool?: string;
  toolUseId?: string;
  server?: string;
  shotKb?: number;
  write?: string;
  file?: string;
  edits?: Edit[];
  command?: string;
  readRange?: { offset?: number; limit?: number };
  hits?: string[];
  shellFiles?: ShellFile[];
  exitCode?: number;
  target?: string;
  subagent?: StepSubagent;
  todos?: Todo[];
  pending?: boolean;
  durationMs?: number;
  resultChars?: number;
  error?: boolean;
  tokens?: Tokens;
  cost?: Tokens;
  context?: number;
  contextPercent?: number;
  model?: string;
  modelFrom?: string;
  messageId?: string;
};

export interface SubagentInfo {
  agentId: string;
  runId?: string;
  label: string;
  status: "running" | "done" | "failed" | "stopped";
  prompt: string;
  result: string | null;
  [field: string]: unknown;
}

/** `agents.trace` reply and the `agents.trace.<id>` topic payload. */
export interface TraceReply {
  steps: TraceStep[];
  cwd?: string;
  subagents?: SubagentInfo[];
}

export type FileGit = "untracked" | "deleted" | "added" | "modified" | "conflict" | "outside" | "clean";

export interface TraceFilesReply {
  status: Record<string, FileGit>;
  disk: Record<string, "changed" | "missing">;
}

/** `agents.tail` topic payload. */
export interface AgentsTail {
  sessionId: string;
  events: TraceStep[];
}

export type StatuslineInstallError = "unknownAccount" | "notRegistered" | "sharedSettings" | "invalidSettings" | "writeFailed";
export type AccountAdminError = "invalidName" | "exists" | "default" | "notFound" | "failed" | "busy";

export interface ShareCounts {
  linked: number;
  unlinked: number;
  skipped: number;
  skippedDevMode: number;
}

export interface AgentsProject {
  key: string;
  path: string;
  name: string;
  position: number;
}

export type PrepareReply =
  | {
      ok: true;
      sessionId: string;
      launchId: string;
      cwd: string;
      launcher: { kind: "claude"; args: { account: string; launchId: string; sessionId: string; resume: boolean } };
      warn?: { live: number; cap: number };
    }
  | { ok: false; error: "cwdMissing"; cwd: string }
  | { ok: false; error: "unknownAccount" | "claudeNotFound"; message?: string };

/** Failure of an action whose error codes the server does not enumerate (marked `string`, not guessed). */
export type Failure<E extends string = string> = { ok: false; error: E; message?: string };

export type UnknownSession = Failure<"unknownSession">;

/** One line of the `agents.search` stream. */
export interface SearchLine {
  sessionId: string;
  snippet: string;
}

type SessionId = { sessionId: string };
type None = Record<string, never>;
type Ok = { ok: true };

export interface BudgetInput {
  id?: string | number;
  account: string;
  project?: string;
  amount: number;
  currency: string;
  period: BudgetPeriod;
  resetDay?: number;
  warnAt?: number;
  critAt?: number;
}

/** Route name (without the `agents.` prefix) -> request input and reply. */
export interface AgentsRoutes {
  prepare: { input: { account: string; sessionId?: string; dir?: string }; reply: PrepareReply };
  "session.stop": { input: SessionId; reply: { ok: true; removed: boolean } | UnknownSession | Failure<"cancelled"> };
  "session.close": { input: SessionId; reply: Ok | UnknownSession | Failure<"notHanging"> };
  "session.restart": { input: SessionId; reply: PrepareReply | UnknownSession | Failure };
  "session.takeover": { input: SessionId; reply: { ok: boolean } | UnknownSession | Failure<"notExternal"> };
  "session.delete": {
    input: { id: string; ids?: undefined } | { ids: string[]; id?: undefined };
    reply: { deleted: string[]; skipped: { id: string; error: string }[] };
  };
  "trash.list": { input: None; reply: { entries: TrashEntry[] } };
  "trash.restore": { input: { id: string }; reply: { ok: true; id: string; title: string | null } | Failure<"exists" | "gone" | "noAccount"> };
  "trash.empty": { input: None; reply: { ok: true; count: number } };
  seen: { input: SessionId; reply: Ok };
  unread: { input: SessionId; reply: Ok };
  shown: { input: { sessionId: string | null }; reply: Ok };
  preview: { input: { sessionId: string | null }; reply: Ok };
  lastResponse: { input: SessionId; reply: { text: string | null } };
  "sessionState.patch": {
    input: { id: string; pinned: "top" | "bottom" | null; name: string | null; archived: boolean };
    reply: Ok | Failure<"invalid">;
  };
  "accounts.list": { input: None; reply: { accounts: AgentAccount[]; active: string } };
  "accounts.setActive": { input: { dir: string }; reply: Ok | Failure<"unknownAccount"> };
  "accounts.prefs.get": { input: None; reply: AccountPrefsMap };
  "accounts.prefs.put": { input: AccountPrefsMap; reply: { ok: true; prefs: AccountPrefsMap } | Failure<"invalid"> };
  "accounts.add": { input: { name: string; share: string[] }; reply: ({ ok: true; id: string } & ShareCounts) | Failure<AccountAdminError> };
  "accounts.edit": {
    input: { id: string; share?: string[] };
    reply: ({ ok: true; shared?: string[] } & Partial<ShareCounts>) | Failure<AccountAdminError>;
  };
  "accounts.delete": { input: { id: string }; reply: { ok: true; wasActive: boolean } | Failure<AccountAdminError> };
  "statusline.status": { input: None; reply: { accounts: Record<string, { installed: boolean; previous: string | null }> } };
  "statusline.install": { input: { account: string }; reply: Ok | Failure<StatuslineInstallError> };
  "statusline.uninstall": { input: { account: string }; reply: Ok | Failure<StatuslineInstallError> };
  "statusline.prompt": { input: None; reply: { show: boolean } };
  "statusline.decline": { input: None; reply: Ok };
  "budget.list": { input: None; reply: { budgets: BudgetView[] } };
  "budget.put": { input: BudgetInput; reply: { ok: true; id: string } | Failure<"invalid"> };
  "budget.delete": { input: { id: string | number }; reply: { ok: boolean } };
  "calibration.put": { input: { account: string; actual: number; effectiveFrom: string | number }; reply: Ok | Failure<"invalid" | "noUsage"> };
  "calibration.clear": { input: { account: string }; reply: Ok };
  "otherUsage.put": {
    input: { account: string; amount: number; currency: string; effectiveFrom: string | number };
    reply: Ok | Failure<"invalid">;
  };
  "otherUsage.clear": { input: { account: string }; reply: Ok };
  skills: { input: { folder?: string }; reply: { skills: SkillEntry[] } };
  trace: { input: SessionId; reply: TraceReply | UnknownSession };
  "trace.agent": { input: { sessionId: string; agentId: string; runId?: string }; reply: { steps: TraceStep[]; cwd?: string } | UnknownSession };
  "trace.files": { input: SessionId; reply: TraceFilesReply | UnknownSession };
  /** The image of a screenshot step (`shotKb`) as a `data:` URL, read from the transcript on demand. */
  "trace.shot": { input: { sessionId: string; toolUseId: string; agentId?: string; runId?: string }; reply: { url: string } | UnknownSession | Failure<"noShot"> };
  "projects.list": { input: None; reply: { projects: AgentsProject[] } };
  "projects.add": { input: { path: string }; reply: Ok | Failure<"badProjectPath"> };
  "projects.remove": { input: { path: string }; reply: { ok: boolean } };
  "projects.suggestions": { input: None; reply: { suggestions: { path: string; name: string }[] } };
  "tree.get": { input: None; reply: AgentsTree };
  "tree.patch": { input: AgentsTreePatch; reply: AgentsTreePatchReply };
}

/** Topic name -> payload (`agents.trace.<id>` carries a `TraceReply`; `agents.status` ids map to a status name). */
export interface AgentsTopics {
  "agents.sessions": AgentSessionView[];
  "agents.status": Record<string, AgentStatus>;
  "agents.usage": AgentsUsage;
  "agents.git": Record<string, GitBadge | null>;
  "agents.tail": AgentsTail;
  "agents.accountPrefs": AccountPrefsMap;
  "launch.ended": { launchId: string; reason: string };
}
