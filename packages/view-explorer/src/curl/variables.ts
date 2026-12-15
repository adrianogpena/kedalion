/** `{{name}}` references against the active environment: defined or not, hover text, completion options (data.md, variables). */
import { explorerCurlStrings as S } from "@kedalion/strings";
import type { CurlEnvVar } from "./client";

export const BUILTINS = ["$uuid", "$timestamp", "$isoTimestamp", "$randomInt"];
const REFERENCE = /\{\{\s*(\$?[\w.-]+)\s*\}\}/g;

export interface Reference {
  name: string;
  from: number;
  to: number;
}
export const references = (text: string): Reference[] => [...text.matchAll(REFERENCE)].map((m) => ({ name: m[1]!, from: m.index, to: m.index + m[0].length }));

/** Enabled variables, a secret only with a stored value. */
const usable = (vars: readonly CurlEnvVar[]) => vars.filter((v) => v.enabled !== false && (!v.secret || v.set));

export function variableInfo(name: string, vars: readonly CurlEnvVar[]): { defined: boolean; title: string } {
  const found = usable(vars).find((v) => v.name === name);
  if (found) return { defined: true, title: `${name} = ${found.secret ? S.secret : (found.value ?? "")}` };
  if (BUILTINS.includes(name)) return { defined: true, title: `${name} · ${S.builtin}` };
  return { defined: false, title: `${name} · ${S.undefinedVar}` };
}

export interface VariableOption {
  label: string;
  detail: string;
}

/** What `{{partial` completes to: matches anywhere, prefix matches first. */
export function variableOptions(partial: string, vars: readonly CurlEnvVar[]): VariableOption[] {
  const seen = new Set<string>();
  const all: VariableOption[] = [];
  for (const v of usable(vars)) {
    if (seen.has(v.name)) continue;
    seen.add(v.name);
    all.push({ label: v.name, detail: v.secret ? S.secret : (v.value ?? "") });
  }
  for (const name of BUILTINS) all.push({ label: name, detail: S.builtin });
  const needle = partial.toLowerCase();
  const rank = (o: VariableOption) => o.label.toLowerCase().indexOf(needle);
  return all.filter((o) => rank(o) >= 0).sort((a, b) => Number(rank(a) > 0) - Number(rank(b) > 0));
}
