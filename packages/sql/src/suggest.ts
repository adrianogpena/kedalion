import { tokenize } from "@kedalion/lex";
import { dictionary, lit, MAX_COLUMNS, tableNames } from "./introspect";
import type { SessionManager } from "./sessions";

export const MAX_SUGGESTIONS = 5;

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** At most 5 names, closest first: case-insensitive match, then substring, then edit distance 2 or less. */
export function closest(input: string, names: readonly string[], max = MAX_SUGGESTIONS): string[] {
  const low = input.toLowerCase();
  const ranked: { name: string; tier: number; d: number }[] = [];
  for (const name of new Set(names)) {
    if (name === input) continue;
    const n = name.toLowerCase();
    const d = distance(low, n);
    const tier = n === low ? 0 : n.includes(low) || low.includes(n) ? 1 : d <= 2 ? 2 : 3;
    if (tier < 3) ranked.push({ name, tier, d });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.d - b.d || a.name.localeCompare(b.name));
  return ranked.slice(0, max).map((r) => r.name);
}

export interface TableRef {
  owner?: string;
  name: string;
}

const LEAD = new Set(["from", "join", "update", "into"]);

/** The tables a statement names after FROM, JOIN, UPDATE and INTO (uppercased). */
export function tablesIn(sql: string): TableRef[] {
  const t = tokenize(sql).filter((x) => x.kind !== "whitespace" && x.kind !== "comment");
  const out: TableRef[] = [];
  const word = (i: number) => (t[i]?.kind === "identifier" || t[i]?.kind === "quotedIdentifier" ? t[i]!.text.replace(/"/g, "").toUpperCase() : undefined);
  for (let i = 0; i < t.length; i++) {
    if (!LEAD.has(t[i]!.text.toLowerCase()) || t[i]!.kind !== "keyword") continue;
    let j = i + 1;
    for (;;) {
      const a = word(j);
      if (!a) break;
      j++;
      if (t[j]?.text === ".") {
        const b = word(j + 1);
        if (!b) break;
        out.push({ owner: a, name: b });
        j += 2;
      } else out.push({ name: a });
      if (word(j)) j++;
      if (t[j]?.text !== "," || t[i]!.text.toLowerCase() !== "from") break;
      j++;
    }
  }
  return out;
}

/** Candidate names for an ORA-00942 (missing tables) or ORA-00904 (columns) error of `sql`; empty when unsure or the lookup fails. */
export async function suggestForError(s: SessionManager, id: string, sql: string, message: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const tables = tablesIn(sql);
    if (/ORA-00942/.test(message)) {
      const found: string[] = [];
      for (const t of tables) {
        const names = await tableNames(s, id, t.owner, signal);
        if (names.includes(t.name)) continue;
        found.push(...closest(t.name, names));
      }
      return [...new Set(found)].slice(0, MAX_SUGGESTIONS);
    }
    const bad = /"([^"]+)": invalid identifier/.exec(message)?.[1];
    if (/ORA-00904/.test(message) && bad && tables.length) {
      const list = [...new Set(tables.map((t) => t.name))].map(lit).join(", ");
      const r = await dictionary(s, id, `select distinct column_name from all_tab_columns where table_name in (${list})`, signal, MAX_COLUMNS);
      return closest(bad, r.rows.map((x) => String(x[0])));
    }
  } catch {
    return [];
  }
  return [];
}
