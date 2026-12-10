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

export type Step = {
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

export type CostFn = (model: string, tokens: Tokens) => Tokens | undefined;
