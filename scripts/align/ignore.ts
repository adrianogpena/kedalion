// Findings of scripts/align-check.ts that were looked at and are intended. Each entry: the check (`kind`), a pattern
// over the finding's `sel` + `ctx` text, and why. Keep the list short; prefer fixing the CSS.
export interface Finding { kind: string; off: number; sel: string; ctx: string; x: number; y: number }

export const IGNORE: { kind: string; match: RegExp; why: string }[] = [
  { kind: "ROW-V", match: /nc-chord.*nc-kb-row/, why: "Keybinding rows: the key buttons sit on the title line, the command id is below" },
];

export const isIgnored = (f: Finding): boolean => IGNORE.some((i) => i.kind === f.kind && i.match.test(`${f.sel} ${f.ctx}`));
