import type { SubagentInfo, TraceStep } from "@kedalion/contract/agents";

export type StepKind = TraceStep["kind"];
export const STEP_KINDS: StepKind[] = ["user", "assistant", "thinking", "tool"];

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Step extends TraceStep {
  detail: string;
  source?: "skill" | "agent" | "task" | "system" | "shell";
  error?: boolean;
  ts?: number;
  durationMs?: number;
  tool?: string;
  toolUseId?: string;
  pending?: boolean;
  file?: string;
  edits?: { old: string; new: string }[];
  command?: string;
  readRange?: { offset?: number; limit?: number };
  hits?: string[];
  shellFiles?: { op: ShellOp; path: string }[];
  exitCode?: number;
  target?: string;
  subagent?: { type?: string; description?: string; model?: string; agentId?: string; background?: boolean };
  notice?: { toolUseId: string; status?: string; summary?: string };
  marker?: "interrupt" | "denied" | "continued";
  tokens?: Tokens;
  cost?: Tokens;
  context?: number;
  contextPercent?: number;
  model?: string;
  messageId?: string;
  resultChars?: number;
  sidechain?: boolean;
  area?: string;
  server?: string;
  shotKb?: number;
  write?: string;
}

export type ShellOp = "write" | "edit" | "delete" | "move-from" | "move-to" | "restore";

export const asSteps = (steps: readonly TraceStep[]): Step[] => steps as Step[];

/** A step with its position in the session (0 = oldest). */
export interface Entry {
  step: Step;
  i: number;
  /** Folded row: the newest of `members` (oldest first); `ms` is their summed time. */
  fold?: { members: number[]; ms: number };
}

export interface Filters {
  kinds: StepKind[];
  tool: string;
  area: string;
  server: string;
  errorsOnly: boolean;
  query: string;
}

export const noFilters = (): Filters => ({ kinds: [...STEP_KINDS], tool: "", area: "", server: "", errorsOnly: false, query: "" });

export const filtersActive = (f: Filters): boolean => f.kinds.length !== STEP_KINDS.length || !!f.tool || !!f.area || !!f.server || f.errorsOnly || !!f.query.trim();

export const entriesOf = (steps: Step[]): Entry[] => steps.map((step, i) => ({ step, i }));

export const isMcp = (s: Step): boolean => !!s.tool && s.tool.startsWith("mcp__");

export function areaOf(s: Step): string {
  if (isMcp(s)) return "mcp";
  if (s.area) return s.area;
  if (s.kind === "user") return s.source === "agent" || s.source === "task" ? "agents" : "you";
  if (s.kind === "tool") return "shell";
  return "model";
}

export function applyFilters(entries: Entry[], f: Filters): Entry[] {
  const q = f.query.trim().toLowerCase();
  return entries.filter(({ step: s }) => {
    if (!f.kinds.includes(s.kind)) return false;
    if (f.tool && s.tool !== f.tool) return false;
    if (f.area && areaOf(s) !== f.area) return false;
    if (f.server && s.server !== f.server) return false;
    if (f.errorsOnly && !s.error) return false;
    if (q && !`${s.label}\n${s.detail}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

const plainCall = (s: Step) => s.kind === "tool" && !s.error && !s.pending && !s.marker && s.durationMs !== undefined;

/** Folds finished tool calls that follow one another in one area (same sidechain side) into one entry, the newest of them. */
export function foldEntries(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (const e of entries) {
    const prev = out[out.length - 1];
    const s = e.step;
    if (prev && plainCall(s) && plainCall(prev.step) && areaOf(prev.step) === areaOf(s) && !!prev.step.sidechain === !!s.sidechain) {
      const f = prev.fold ?? { members: [prev.i], ms: prev.step.durationMs ?? 0 };
      out[out.length - 1] = { ...e, fold: { members: [...f.members, e.i], ms: f.ms + (s.durationMs ?? 0) } };
      continue;
    }
    out.push(e);
  }
  return out;
}

export interface Group {
  /** Entries of the run, in list order. */
  run: Entry[];
  /** Key: step position of the first entry of the run. */
  key: number;
  thinking: number;
  shell: number;
  ms: number;
}

export type Row = { row: Entry } | { group: Group };

export const GROUP_MIN = 3;

const quiet = (e: Entry) => e.step.kind === "thinking" || (e.step.kind === "tool" && areaOf(e.step) === "shell" && !e.step.error);

/** Collapses runs of `GROUP_MIN` or more thinking / quiet shell steps into one group row. `entries` are in display order. */
export function groupRows(entries: Entry[]): Row[] {
  const out: Row[] = [];
  let run: Entry[] = [];
  const flush = () => {
    if (run.length >= GROUP_MIN) {
      const thinking = run.filter((e) => e.step.kind === "thinking").length;
      out.push({ group: { run, key: run[0]!.i, thinking, shell: run.length - thinking, ms: run.reduce((n, e) => n + (e.fold?.ms ?? e.step.durationMs ?? 0), 0) } });
    } else for (const e of run) out.push({ row: e });
    run = [];
  };
  for (const e of entries) {
    if (quiet(e)) run.push(e);
    else {
      flush();
      out.push({ row: e });
    }
  }
  flush();
  return out;
}

/** Names of the tools the session called, most used first. */
export function toolNames(steps: Step[]): string[] {
  const n = new Map<string, number>();
  for (const s of steps) if (s.tool) n.set(s.tool, (n.get(s.tool) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
}

export const serverNames = (steps: Step[]): string[] => [...new Set(steps.map((s) => s.server).filter((v): v is string => !!v))].sort();

/** The nearest entry before (`dir` -1) or after (`dir` 1) position `from` that satisfies `match`. */
export function findFrom(entries: Entry[], from: number, dir: 1 | -1, match: (s: Step) => boolean): Entry | undefined {
  for (let k = from + dir; k >= 0 && k < entries.length; k += dir) if (match(entries[k]!.step)) return entries[k];
  return undefined;
}

export const isError = (s: Step): boolean => s.error === true;
export const isPrompt = (s: Step): boolean => s.kind === "user" && !s.sidechain && !s.source;

/** The slowest tool calls: relative duration of each (0..1) and whether it counts as slow (>= 50% of the longest). */
export function durationBars(steps: Step[]): { max: number; ratio(ms: number | undefined): number; slow(ms: number | undefined): boolean } {
  const max = Math.max(1, ...steps.filter((s) => s.kind === "tool" && s.durationMs !== undefined).map((s) => s.durationMs!));
  return { max, ratio: (ms) => (ms === undefined ? 0 : ms / max), slow: (ms) => ms !== undefined && ms / max >= 0.5 };
}

export function fmtDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function fmtTokens(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "";
  if (n < 1000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export const fmtMoney = (n: number): string => `$${n.toFixed(2)}`;

export function fmtClock(ts: number | undefined): string {
  if (ts === undefined) return "";
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export const fmtDelta = (n: number): string => `${n >= 0 ? "+" : "−"}${fmtTokens(Math.abs(n))}`;

/** `mcp__<server>__<tool>` reads as `<tool>`; a leading word repeating the server's last word is dropped. */
export function mcpName(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return tool;
  const w = m[1]!.split(/[-_]/).pop()!;
  return m[2]!.startsWith(`${w}_`) ? m[2]!.slice(w.length + 1) : m[2]!;
}

export const serverShort = (server: string): string => server.split(/[-_]/).pop() ?? server;

const INCOMING: Record<string, string> = { agent: "Message", task: "Result" };

/** Kind column of a row. */
export function kindName(s: Step): string {
  if (s.tool === "Agent") return "→ Agent";
  if (s.tool) return isMcp(s) ? mcpName(s.tool) : s.tool;
  if (s.source && INCOMING[s.source]) return `← ${INCOMING[s.source]}`;
  return s.source ?? s.kind;
}

export const isIncoming = (s: Step): boolean => s.kind === "user" && (s.source === "agent" || s.source === "task");

export const THINKING_PLACEHOLDER = "keeps no thinking text";
export const isHiddenThinking = (s: Step): boolean => s.kind === "thinking" && s.detail.includes(THINKING_PLACEHOLDER);

/** Id of the agent a step belongs to (Agent call, its message and its result). */
export function agentIdOf(s: Step, steps: readonly Step[]): string | undefined {
  if (s.tool === "Agent") return s.subagent?.agentId ?? /agentId:\s*([\w-]+)/.exec(s.detail)?.[1];
  if (s.source === "task" && s.notice) {
    const launch = steps.find((x) => x.tool === "Agent" && x.toolUseId === s.notice!.toolUseId);
    return launch ? agentIdOf(launch, steps) : undefined;
  }
  if (s.source === "agent") return /from="([\w-]+)"/.exec(s.detail)?.[1];
  return undefined;
}

export interface AgentLink {
  /** Position of the linked step. */
  i: number;
  role: "Launch" | "Report" | "Done";
  /** Arrow: outgoing launch `→`, incoming `←`. */
  arrow: string;
}

const roleOf = (s: Step): AgentLink["role"] | undefined => (s.tool === "Agent" ? "Launch" : s.source === "agent" ? "Report" : s.source === "task" ? "Done" : undefined);

/** Other steps of the same agent as step `i`; empty when the step has no agent. */
export function agentLinks(steps: readonly Step[], i: number): AgentLink[] {
  const s = steps[i];
  const id = s && agentIdOf(s, steps);
  if (!s || !id) return [];
  const out: AgentLink[] = [];
  steps.forEach((x, k) => {
    if (k === i || agentIdOf(x, steps) !== id) return;
    const role = roleOf(x);
    if (role) out.push({ i: k, role, arrow: role === "Launch" ? "→" : "←" });
  });
  return out;
}

/** Description of the agent of step `i`: the launching step's, else the agents list's. */
export function agentName(steps: readonly Step[], i: number, agents: readonly SubagentInfo[] = []): string | undefined {
  const s = steps[i];
  const id = s && agentIdOf(s, steps);
  if (!id) return undefined;
  const launch = steps.find((x) => x.tool === "Agent" && agentIdOf(x, steps) === id);
  return launch?.subagent?.description ?? (agents.find((a) => a.agentId === id) as { label?: string } | undefined)?.label;
}

export function hasTokens(n: number | undefined): n is number {
  return n !== undefined;
}

export interface ToolStat {
  tool: string;
  calls: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  resultTokens: number;
}

export const resultTokens = (s: Step): number | undefined => (s.resultChars !== undefined ? Math.ceil(s.resultChars / 4) : undefined);

export function toolStats(steps: Step[]): ToolStat[] {
  const m = new Map<string, ToolStat>();
  for (const s of steps) {
    if (s.kind !== "tool" || !s.tool) continue;
    const x = m.get(s.tool) ?? { tool: s.tool, calls: 0, errors: 0, totalMs: 0, maxMs: 0, resultTokens: 0 };
    x.calls++;
    if (s.error) x.errors++;
    const d = s.durationMs ?? 0;
    x.totalMs += d;
    if (d > x.maxMs) x.maxMs = d;
    x.resultTokens += resultTokens(s) ?? 0;
    m.set(s.tool, x);
  }
  return [...m.values()].sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
}

export interface SessionTotals extends Tokens {
  peakContext: number;
  turns: number;
  spanMs: number;
  cost: number;
  unpricedTokens: number;
}

const sumTokens = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite;
const sumCost = (c: Tokens | undefined) => (c ? c.input + c.output + c.cacheRead + c.cacheWrite : 0);

export function totalsOf(steps: Step[]): SessionTotals {
  const t: SessionTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, peakContext: 0, turns: 0, spanMs: 0, cost: 0, unpricedTokens: 0 };
  let first: number | undefined;
  let last: number | undefined;
  for (const s of steps) {
    if (s.ts !== undefined) {
      first ??= s.ts;
      last = s.ts;
    }
    if (s.tokens) {
      t.turns++;
      t.input += s.tokens.input;
      t.output += s.tokens.output;
      t.cacheRead += s.tokens.cacheRead;
      t.cacheWrite += s.tokens.cacheWrite;
      if (s.cost) t.cost += sumCost(s.cost);
      else t.unpricedTokens += sumTokens(s.tokens);
    }
    if (s.context && s.context > t.peakContext) t.peakContext = s.context;
  }
  if (first !== undefined && last !== undefined) t.spanMs = last - first;
  return t;
}

export interface StepInfo {
  /** Position of the first step of the same request, when this is not it. */
  head?: number;
  group: number;
  members: number[];
  /** Context change since the previous request that reported one. */
  delta?: number;
}

/** Request grouping and context change per step. */
export function infoOf(steps: Step[]): StepInfo[] {
  const first = new Map<string, number>();
  const all = new Map<string, number[]>();
  steps.forEach((s, i) => {
    if (!s.messageId) return;
    if (!first.has(s.messageId)) first.set(s.messageId, i);
    all.set(s.messageId, [...(all.get(s.messageId) ?? []), i]);
  });
  let prev: number | undefined;
  return steps.map((s, i) => {
    const h = s.messageId ? first.get(s.messageId) : undefined;
    const members = s.messageId ? (all.get(s.messageId) ?? []) : [];
    const info: StepInfo = { group: Math.max(1, members.length), members: members.length > 1 ? members : [] };
    if (h !== undefined && h !== i) info.head = h;
    if (s.context !== undefined) {
      if (prev !== undefined) info.delta = s.context - prev;
      prev = s.context;
    }
    return info;
  });
}

/** The request that made step `i`: the nearest step at or before it that carries tokens. */
export function requestOf(steps: Step[], i: number): Step | undefined {
  for (let k = i; k >= 0; k--) if (steps[k]!.tokens) return steps[k];
  return undefined;
}

// ---------- files ----------

export type FileKind = "created" | "modified" | "deleted" | "read";

export interface FileEntry {
  file: string;
  reads: number;
  edits: Array<{ i: number; old: string; new: string; error: boolean; ts?: number; turn: number }>;
  kind: FileKind;
  added: number;
  removed: number;
  failed: number;
  firstI: number;
  lastI: number;
  ranges: string[];
  hits: number;
  shell: Array<{ i: number; op: ShellOp; turn: number }>;
  turns: number[];
  readChars: number;
}

export const fileKey = (p: string): string => p.replace(/\\/g, "/").toLowerCase();

const SHELL_WRITES = new Set<ShellOp>(["write", "edit", "delete", "move-from", "move-to"]);

function rangeLabel(r: { offset?: number; limit?: number } | undefined): string {
  if (!r) return "all";
  const from = r.offset ?? 1;
  return r.limit !== undefined ? `${from}-${from + r.limit - 1}` : `from ${from}`;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

const MAX_DIFF_LINES = 1500;

/** Line diff of two texts (LCS); past `MAX_DIFF_LINES` lines: all removed, all added. */
export function lineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return [...a.map((text): DiffLine => ({ kind: "del", text })), ...b.map((text): DiffLine => ({ kind: "add", text }))];
  }
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) out.push({ kind: "del", text: a[i++]! });
    else out.push({ kind: "add", text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! });
  while (j < b.length) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** Lines added and removed by a change. */
export function changeSize(old: string, next: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lineDiff(old, next)) {
    if (l.kind === "add") added++;
    else if (l.kind === "del") removed++;
  }
  return { added, removed };
}

/** Files the session read, changed or searched, most changed first. */
export function filesOf(steps: Step[]): FileEntry[] {
  const m = new Map<string, FileEntry>();
  let head = -1;
  const turns = steps.map((s, i) => {
    if (isPrompt(s)) head = i;
    return head;
  });
  const addTurn = (x: FileEntry, turn: number) => {
    if (!x.turns.includes(turn)) x.turns.push(turn);
  };
  const get = (file: string, i: number): FileEntry => {
    const k = fileKey(file);
    let x = m.get(k);
    if (!x) {
      x = { file, reads: 0, edits: [], kind: "read", added: 0, removed: 0, failed: 0, firstI: i, lastI: i, ranges: [], hits: 0, shell: [], readChars: 0, turns: [] };
      m.set(k, x);
    }
    x.lastI = i;
    return x;
  };
  steps.forEach((s, i) => {
    if (s.kind !== "tool") return;
    if (s.file) {
      const x = get(s.file, i);
      if (s.edits) {
        for (const e of s.edits) {
          x.edits.push({ i, old: e.old, new: e.new, error: s.error === true, turn: turns[i]!, ...(s.ts !== undefined ? { ts: s.ts } : {}) });
          addTurn(x, turns[i]!);
          if (s.error === true) x.failed++;
          else {
            const size = changeSize(e.old, e.new);
            x.added += size.added;
            x.removed += size.removed;
          }
        }
      } else {
        x.reads++;
        x.readChars += s.resultChars ?? 0;
        const r = rangeLabel(s.readRange);
        if (!x.ranges.includes(r)) x.ranges.push(r);
      }
    }
    for (const f of s.shellFiles ?? []) {
      const x = get(f.path, i);
      x.shell.push({ i, op: f.op, turn: turns[i]! });
      if (f.op !== "restore") addTurn(x, turns[i]!);
    }
    for (const h of s.hits ?? []) {
      const x = m.get(fileKey(h));
      if (x) x.hits++;
    }
  });
  for (const x of m.values()) {
    const last = x.shell[x.shell.length - 1];
    if (last && (last.op === "delete" || last.op === "move-from")) x.kind = "deleted";
    else if (x.edits.length > 0 || x.shell.some((s) => SHELL_WRITES.has(s.op))) x.kind = x.edits.length > 0 && x.edits[0]!.old === "" ? "created" : "modified";
  }
  const weight = (x: FileEntry) => x.edits.length + x.shell.length;
  return [...m.values()].sort((a, b) => weight(b) - weight(a) || b.reads - a.reads || a.file.localeCompare(b.file));
}

export type FileFilter = "all" | "edited" | "read" | "shell";

/** `turn`: position of a prompt step, or undefined for all turns. */
export function filterFiles(files: FileEntry[], kind: FileFilter, turn?: number): FileEntry[] {
  return files.filter((f) => {
    if (kind === "edited" && f.kind === "read") return false;
    if (kind === "read" && f.reads === 0) return false;
    if (kind === "shell" && f.shell.length === 0) return false;
    return turn === undefined || f.turns.includes(turn);
  });
}

/** Joined before/after text of all edits of a file, for one diff view. */
export function editPairs(f: FileEntry): { old: string; new: string; error: boolean }[] {
  return f.edits.map((e) => ({ old: e.old, new: e.new, error: e.error }));
}

// ---------- prompts and stats ----------

export interface PromptRow {
  /** Step position of the prompt. */
  i: number;
  n: number;
  head: string;
  length: number;
  steps: number;
  tools: number;
  errors: number;
  toolMs: number;
  outputTokens: number;
  cost: number;
}

export function promptsOf(steps: Step[]): PromptRow[] {
  const idx = steps.map((s, i) => (isPrompt(s) ? i : -1)).filter((i) => i >= 0);
  return idx.map((i, n) => {
    const slice = steps.slice(i, idx[n + 1] ?? steps.length);
    return {
      i,
      n: n + 1,
      head: steps[i]!.label,
      length: steps[i]!.detail.length,
      steps: slice.length,
      tools: slice.filter((s) => s.kind === "tool").length,
      errors: slice.filter((s) => s.error).length,
      toolMs: slice.reduce((a, s) => a + (s.kind === "tool" ? (s.durationMs ?? 0) : 0), 0),
      outputTokens: slice.reduce((a, s) => a + (s.tokens?.output ?? 0), 0),
      cost: slice.reduce((a, s) => a + sumCost(s.cost), 0),
    };
  });
}

export interface ModelStat {
  model: string;
  steps: number;
  tokens: number;
  cost: number;
}

export interface Stats {
  steps: number;
  toolCalls: number;
  errors: number;
  totals: SessionTotals;
  byArea: { area: string; n: number }[];
  tools: ToolStat[];
  models: ModelStat[];
  kindCost: { kind: keyof Tokens; tokens: number; cost: number }[];
  toolMs: number;
  waitMs: number;
  context: number[];
  heaviest: { i: number; tool: string; label: string; tokens: number }[];
  prompts: { count: number; avg: number; longest: number };
  main: { steps: number; tools: number; tokens: number; cost: number };
  sub: { steps: number; tools: number; tokens: number; cost: number };
  errorGroups: { text: string; n: number }[];
  files: { kind: FileKind; n: number }[];
}

export function shortModel(model: string): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(model);
  return m === null ? model : `${m[1]} ${m[2]}${m[3] !== undefined ? `.${m[3]}` : ""}`;
}

export function statsOf(steps: Step[]): Stats {
  const totals = totalsOf(steps);
  const area = new Map<string, number>();
  for (const s of steps) area.set(areaOf(s), (area.get(areaOf(s)) ?? 0) + 1);
  const models = new Map<string, ModelStat>();
  for (const s of steps) {
    if (!s.tokens) continue;
    const name = s.model ? shortModel(s.model) : "unknown";
    const x = models.get(name) ?? { model: name, steps: 0, tokens: 0, cost: 0 };
    x.steps++;
    x.tokens += sumTokens(s.tokens);
    x.cost += sumCost(s.cost);
    models.set(name, x);
  }
  const priced = steps.filter((s) => s.tokens && s.cost);
  const kinds: (keyof Tokens)[] = ["input", "output", "cacheRead", "cacheWrite"];
  const toolMs = steps.reduce((a, s) => a + (s.kind === "tool" ? (s.durationMs ?? 0) : 0), 0);
  const waitMs = steps.reduce((a, s) => a + (s.kind === "assistant" || s.kind === "thinking" ? (s.durationMs ?? 0) : 0), 0);
  const side = (list: Step[]) => ({
    steps: list.length,
    tools: list.filter((s) => s.kind === "tool").length,
    tokens: list.reduce((a, s) => a + (s.tokens ? sumTokens(s.tokens) : 0), 0),
    cost: list.reduce((a, s) => a + sumCost(s.cost), 0),
  });
  const errs = new Map<string, number>();
  for (const s of steps) if (s.error) errs.set(`${s.tool ?? s.kind}: ${s.label}`.slice(0, 70), (errs.get(`${s.tool ?? s.kind}: ${s.label}`.slice(0, 70)) ?? 0) + 1);
  const lens = promptsOf(steps).map((p) => p.length);
  const fileKinds = new Map<FileKind, number>();
  for (const f of filesOf(steps)) fileKinds.set(f.kind, (fileKinds.get(f.kind) ?? 0) + 1);
  return {
    steps: steps.length,
    toolCalls: steps.filter((s) => s.kind === "tool").length,
    errors: steps.filter((s) => s.error).length,
    totals,
    byArea: [...area.entries()].map(([a, n]) => ({ area: a, n })).sort((a, b) => b.n - a.n),
    tools: toolStats(steps),
    models: [...models.values()].sort((a, b) => b.steps - a.steps),
    kindCost: kinds.map((kind) => ({
      kind,
      tokens: steps.reduce((a, s) => a + (s.tokens?.[kind] ?? 0), 0),
      cost: priced.reduce((a, s) => a + (s.cost?.[kind] ?? 0), 0),
    })),
    toolMs,
    waitMs,
    context: steps.filter((s) => s.context !== undefined).map((s) => s.context!),
    heaviest: steps
      .map((s, i) => ({ i, tool: s.tool ?? "", label: s.label, tokens: resultTokens(s) ?? 0 }))
      .filter((x) => x.tool && x.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 10),
    prompts: { count: lens.length, avg: lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 0, longest: Math.max(0, ...lens) },
    main: side(steps.filter((s) => !s.sidechain)),
    sub: side(steps.filter((s) => s.sidechain)),
    errorGroups: [...errs.entries()].map(([text, n]) => ({ text, n })).sort((a, b) => b.n - a.n),
    files: [...fileKinds.entries()].map(([kind, n]) => ({ kind, n })),
  };
}

/** The step as markdown, for copying. */
export function stepMarkdown(s: Step, kindLabel: string): string {
  const head = `**${kindLabel}:** ${s.label}`;
  return s.kind === "tool" ? `${head}\n\n\`\`\`\n${s.detail}\n\`\`\`` : `${head}\n\n${s.detail}`;
}

/** Index of the prompt turn (1-based) a step belongs to; 0 before the first prompt. */
export function turnOf(steps: Step[], i: number): number {
  let n = 0;
  for (let k = 0; k <= i && k < steps.length; k++) if (isPrompt(steps[k]!)) n++;
  return n;
}
