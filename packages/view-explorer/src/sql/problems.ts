/** Lint problems as the Problems list reads them. */
import type { SqlLintSeverity, SqlProblem } from "../../../lex/src/lint";
import { explorerStepsStrings as S } from "@kedalion/strings";

/** Most severe first. */
export const SEVERITIES: readonly SqlLintSeverity[] = ["error", "warning", "info"];

export const TONES: Record<SqlLintSeverity, "crit" | "warn" | "info"> = { error: "crit", warning: "warn", info: "info" };

export const problemMessage = (p: SqlProblem): string => S.lint[p.code].replace(/\{([a-z]+)\}/g, (all, key: string) => p.params?.[key] ?? all);

export function worstSeverity(problems: readonly SqlProblem[]): SqlLintSeverity | undefined {
  return SEVERITIES.find((s) => problems.some((p) => p.severity === s));
}

/** By severity, then by position. */
export const bySeverity = (problems: readonly SqlProblem[]): SqlProblem[] =>
  [...problems].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.from - b.from || a.to - b.to);

/** Offsets where each line starts. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** 1-based line of an offset. */
export function lineOf(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
