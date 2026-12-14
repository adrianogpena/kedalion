import type { Tokens, TraceStep } from "@kedalion/contract/agents";

export type { Edit, Notice, ShellFile, StepSubagent, Todo, Tokens, TraceArea } from "@kedalion/contract/agents";
export type Step = TraceStep;

export type CostFn = (model: string, tokens: Tokens) => Tokens | undefined;
