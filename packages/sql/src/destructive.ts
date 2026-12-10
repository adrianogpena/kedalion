import { tokenize } from "@kedalion/lex";

/** The statement with comments removed and string and quoted-identifier contents blanked. */
function normalize(sql: string): string {
  return tokenize(sql)
    .map((t) => (t.kind === "comment" ? " " : t.kind === "string" ? "''" : t.kind === "quotedIdentifier" ? '""' : t.text))
    .join("")
    .trim()
    .replace(/;\s*$/, "")
    .trim();
}

const WORDS = "drop|truncate|merge|delete|update|alter|execute\\s+immediate";

function hasTopLevelWhere(text: string): boolean {
  let s = text;
  for (;;) {
    const next = s.replace(/\([^()]*\)/g, " ");
    if (next === s) break;
    s = next;
  }
  return /\bwhere\b/i.test(s);
}

function risky(statement: string): boolean {
  const s = statement.trim().toLowerCase();
  if (/^(?:drop|truncate|merge)\b/.test(s)) return true;
  if (/^(?:delete|update)\b/.test(s)) return !hasTopLevelWhere(s);
  if (/^alter\b/.test(s)) return /\b(?:drop|truncate)\b/.test(s);
  return /^execute\s+immediate\b/.test(s);
}

const BLOCK_PART = new RegExp(`^(?:[\\s\\S]*?\\b(?:begin|then|else|loop)\\s+)?((?:${WORDS})\\b[\\s\\S]*)$`, "i");

/** The destructive statements of `sql` (one statement, or one `declare`/`begin` block split on `;`), per the Explorer runner rule. */
export function destructiveStatements(sql: string): string[] {
  const text = normalize(sql);
  if (/^(?:declare|begin)\b/i.test(text)) {
    return text
      .replace(/\bfor\s+update\b/gi, " ")
      .split(";")
      .map((p) => BLOCK_PART.exec(p.trim())?.[1])
      .filter((p): p is string => !!p && risky(p));
  }
  return risky(text) ? [sql.trim()] : [];
}
