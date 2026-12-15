import type { TraceStep } from "@kedalion/contract/agents";
import { agentsTranscriptStrings as S } from "@kedalion/strings";

export type Mode = "full" | "compact";

export const PAGE = 20;

const str = (s: TraceStep, k: keyof TraceStep): string => (typeof s[k] === "string" ? (s[k] as string) : "");
const num = (s: TraceStep, k: keyof TraceStep): number | undefined => (typeof s[k] === "number" && Number.isFinite(s[k]) ? (s[k] as number) : undefined);
const obj = <T>(s: TraceStep, k: keyof TraceStep): T | undefined => (s[k] && typeof s[k] === "object" ? (s[k] as T) : undefined);

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SubagentView {
  type?: string;
  description?: string;
  model?: string;
  result?: string;
  tokens?: number;
  toolUses?: number;
  durationMs?: number;
}

export interface Edit {
  old: string;
  new: string;
}

export interface ToolView {
  step: TraceStep;
  name: string;
  label: string;
  status: "running" | "error" | "ok";
  input: string;
  output: string;
  result: string;
  server: string;
  shotKb?: number;
  exit?: number;
  denied: boolean;
  durationMs?: number;
  readRange?: string;
  edits?: Edit[];
  subagent?: SubagentView;
}

export interface TurnMeta {
  failed: boolean;
  seconds?: number;
  model?: string;
  input: number;
  output: number;
  cachePct?: number;
  cost?: number;
}

export interface Turn {
  key: string;
  prompt?: TraceStep;
  steps: TraceStep[];
  calls: TraceStep[];
  final?: TraceStep;
  inter: TraceStep[];
  error?: string;
  sig: string;
}

const IN_TURN_SOURCES = new Set(["agent", "task", "system", "shell"]);

/** A user step that continues the turn (interrupt/denied marker, injected source, task notice) instead of opening one. */
function continuesTurn(s: TraceStep): boolean {
  const marker = str(s, "marker");
  if (marker === "interrupt" || marker === "denied") return true;
  if (IN_TURN_SOURCES.has(str(s, "source"))) return true;
  return s.notice !== undefined && s.notice !== null;
}

const isCall = (s: TraceStep): boolean => s.kind === "tool";

function sigOf(steps: TraceStep[]): string {
  let h = `${steps.length}`;
  for (const s of steps) h += `|${str(s, "detail").length}${s.pending ? "p" : ""}${s.error ? "e" : ""}${num(s, "durationMs") ?? ""}`;
  return h;
}

/** Groups the steps (sidechain steps dropped) into turns: a prompt, its steps, the final reply, folded calls. */
export function buildTurns(steps: readonly TraceStep[]): Turn[] {
  const groups: { prompt?: TraceStep; steps: TraceStep[] }[] = [];
  let cur: { prompt?: TraceStep; steps: TraceStep[] } | undefined;
  for (const s of steps) {
    if (s.sidechain === true) continue;
    if (s.kind === "user" && (!cur || !continuesTurn(s))) {
      cur = { prompt: s, steps: [] };
      groups.push(cur);
      continue;
    }
    if (!cur) {
      if (s.kind === "thinking") continue;
      cur = { steps: [] };
      groups.push(cur);
    }
    cur.steps.push(s);
  }
  const seen = new Map<string, number>();
  return groups.map((g) => {
    const first = g.prompt ?? g.steps[0]!;
    const base = `${num(first, "ts") ?? ""}|${first.kind}|${first.label}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const failed = g.steps.find((s) => s.kind === "assistant" && s.error === true);
    const texts = g.steps.filter((s) => s.kind === "assistant" && s.error !== true);
    let lastCall = -1;
    g.steps.forEach((s, i) => {
      if (isCall(s)) lastCall = i;
    });
    const lastText = texts.length ? texts[texts.length - 1]! : undefined;
    const final = lastText && g.steps.indexOf(lastText) > lastCall ? lastText : undefined;
    return {
      key: n ? `${base}#${n}` : base,
      ...(g.prompt ? { prompt: g.prompt } : {}),
      steps: g.steps,
      calls: g.steps.filter(isCall),
      ...(final ? { final } : {}),
      inter: texts.filter((s) => s !== final),
      ...(failed ? { error: str(failed, "detail") || failed.label } : {}),
      sig: sigOf([...(g.prompt ? [g.prompt] : []), ...g.steps]),
    };
  });
}

const RESULT_AT = /\n\n(Result|Error): /;

/** The shown fields of a tool step: input and result text come from `detail` (`<name>\n<input json>[\n\nResult: ...]`). */
export function toolView(step: TraceStep, next?: TraceStep): ToolView {
  const detail = str(step, "detail");
  const name = str(step, "tool") || step.label;
  const m = RESULT_AT.exec(detail);
  const head = m ? detail.slice(0, m.index) : detail;
  const nl = head.indexOf("\n");
  const input = nl >= 0 ? head.slice(nl + 1) : "";
  const result = m ? detail.slice(m.index + m[0].length) : "";
  const label = step.label.startsWith(`${name}(`) && step.label.endsWith(")") ? step.label.slice(name.length + 1, -1) : step.label;
  const error = step.error === true;
  const sub = obj<SubagentView>(step, "subagent");
  const range = obj<{ offset?: number; limit?: number }>(step, "readRange");
  const exit = num(step, "exitCode");
  const denied = error && next?.kind === "user" && str(next, "marker") === "denied";
  const shot = num(step, "shotKb");
  const dur = num(step, "durationMs");
  const edits = Array.isArray(step.edits) ? (step.edits as Edit[]) : undefined;
  return {
    step,
    name,
    label,
    status: step.pending === true ? "running" : error ? "error" : "ok",
    input,
    output: result,
    result: step.pending === true ? S.running : result.split("\n")[0]!.slice(0, 160),
    server: str(step, "server"),
    ...(shot !== undefined ? { shotKb: shot } : {}),
    ...(exit !== undefined && exit !== 0 ? { exit } : {}),
    denied,
    ...(dur !== undefined ? { durationMs: dur } : {}),
    ...(range ? { readRange: `${range.offset ?? 1}-${(range.offset ?? 1) + (range.limit ?? 0)}` } : {}),
    ...(edits ? { edits } : {}),
    ...(sub ? { subagent: sub } : {}),
  };
}

/** `Read ×2, Grep ×1`-style counts, in order of first use; subagent calls count as `Agent`. */
export function toolCounts(calls: readonly TraceStep[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const c of calls) {
    const name = c.subagent ? S.agent : str(c, "tool") || c.label;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts];
}

export const countsText = (calls: readonly TraceStep[]): string => toolCounts(calls).map(([n, c]) => `${n} ×${c}`).join(", ");

export function turnMeta(t: Turn): TurnMeta | undefined {
  const withTokens = t.steps.filter((s) => s.tokens && typeof s.tokens === "object");
  if (withTokens.length === 0 && t.error === undefined) return undefined;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  let hasCost = false;
  let model: string | undefined;
  for (const s of withTokens) {
    const tk = s.tokens as Tokens;
    input += tk.input;
    output += tk.output;
    cacheRead += tk.cacheRead;
    cacheWrite += tk.cacheWrite;
    const c = obj<Tokens>(s, "cost");
    if (c) {
      hasCost = true;
      cost += c.input + c.output + c.cacheRead + c.cacheWrite;
    }
    const mdl = str(s, "model");
    if (mdl) model = mdl;
  }
  const all = [t.prompt, ...t.steps].filter((s): s is TraceStep => !!s);
  const ts = all.map((s) => num(s, "ts")).filter((v): v is number => v !== undefined);
  const prompt = input + cacheRead + cacheWrite;
  return {
    failed: t.error !== undefined,
    ...(ts.length > 1 ? { seconds: Math.round((ts[ts.length - 1]! - ts[0]!) / 1000) } : {}),
    ...(model ? { model } : {}),
    input,
    output,
    ...(prompt > 0 ? { cachePct: Math.round((cacheRead / prompt) * 100) } : {}),
    ...(hasCost ? { cost } : {}),
  };
}

export const fmtN = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fmtDur = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The turn's meta line text. */
export function metaText(m: TurnMeta): string {
  const parts = [m.failed ? S.turnFailed : S.turnDone];
  if (m.seconds !== undefined) parts.push(`${m.seconds} s`);
  if (m.model) parts.push(m.model);
  parts.push(S.metaIn(fmtN(m.input)), S.metaOut(fmtN(m.output)));
  if (m.cachePct !== undefined) parts.push(S.metaCache(m.cachePct));
  if (m.cost !== undefined) parts.push(`$${m.cost.toFixed(2)}`);
  return parts.join(" · ");
}

/** Index of the turn holding the step (by tool use id, else timestamp); -1 when absent. */
export function turnIndexOf(turns: readonly Turn[], at: { toolUseId?: string; ts?: number }): number {
  return turns.findIndex((t) =>
    [t.prompt, ...t.steps].some((s) => !!s && (at.toolUseId !== undefined ? s.toolUseId === at.toolUseId : at.ts !== undefined && s.ts === at.ts)),
  );
}

const modes = new Map<string, Mode>();

/** Per-session view choice, kept in memory only (never stored); a session never opened is Full. */
export const sessionMode = (id: string): Mode => modes.get(id) ?? "compact";
export const setSessionMode = (id: string, mode: Mode): void => void modes.set(id, mode);
