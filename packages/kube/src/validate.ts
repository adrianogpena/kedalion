import { AppError } from "@kedalion/contract";

export const CONTEXT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,199}$/;
export const NAMESPACE_RE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
export const NAME_RE = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
export const KIND_RE = /^[a-z][a-z0-9.]*(\/[a-z0-9.]+)?$/;
export const SELECTOR_RE = /^[A-Za-z0-9_.,=!()/ -]+$/;
export const FIELD_SELECTOR_RE = /^[A-Za-z0-9_.,=!/-]+$/;
export const POD_RE = /^(deployment\/)?[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
export const SINCE_RE = /^[1-9][0-9]{0,3}[smh]$/;
export const SECRET_KIND_RE = /^(secrets?|secret\.v1)$/i;

export const invalid = (message: string) => new AppError("invalid", "invalid_args", message);

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A required, validated value; `hint` (the project default) ends the missing text. */
export function need(value: unknown, name: string, pattern: RegExp, hint = ""): string {
  const t = text(value);
  if (!t) throw invalid(`Missing argument: ${name}. Ask the user which one to use; do not choose it.${hint}`);
  if (!pattern.test(t)) throw invalid(`Invalid ${name}: ${t}`);
  return t;
}

/** An optional value: empty is undefined, a bad one is `Invalid <name>: <v>`. */
export function optional(value: unknown, name: string, pattern: RegExp): string | undefined {
  const t = text(value);
  if (!t) return undefined;
  if (!pattern.test(t)) throw invalid(`Invalid ${name}: ${t}`);
  return t;
}

/** `Math.trunc` then clamp; a non-finite value gives the fallback. */
export function clamp(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.trunc(v), min), max) : fallback;
}

export const validContext = (v: unknown): boolean => typeof v === "string" && CONTEXT_RE.test(v);
export const validNamespace = (v: unknown): boolean => typeof v === "string" && NAMESPACE_RE.test(v);
export const validPod = (v: unknown): boolean => typeof v === "string" && POD_RE.test(v);

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** At most 5 names, closest first: case-insensitive match, then substring, then edit distance 2 or less. */
export function closest(input: string, names: readonly string[]): string[] {
  const low = input.toLowerCase();
  const ranked: [number, string][] = [];
  for (const n of names) {
    const l = n.toLowerCase();
    const rank = l === low ? 0 : l.includes(low) || low.includes(l) ? 1 : distance(l, low) <= 2 ? 2 : 3;
    if (rank < 3) ranked.push([rank, n]);
  }
  return ranked.sort((a, b) => a[0] - b[0]).slice(0, 5).map((r) => r[1]);
}
