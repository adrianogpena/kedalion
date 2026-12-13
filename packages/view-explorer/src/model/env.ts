/** The lines of a `.env` file (explorer.md L228). */

export const ENV_MASK = "••••••••";

export interface EnvLine {
  /** The variable name, or null for a comment, a blank line or a line that sets nothing. */
  key: string | null;
  value: string;
  comment: boolean;
  /** The line as written. */
  raw: string;
}

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=(.*)$/;

/** `KEY=value` lines, `export` optional; quotes around a value are dropped. */
export function parseEnv(text: string): EnvLine[] {
  return text.split(/\r\n?|\n/).map((raw) => {
    const comment = raw.trimStart().startsWith("#");
    const m = comment ? null : ASSIGNMENT.exec(raw);
    if (!m) return { key: null, value: "", comment, raw };
    let value = m[2]!.trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    return { key: m[1]!, value, comment, raw };
  });
}
