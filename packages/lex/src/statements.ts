import { tokenize, type Token } from './tokens';

/** First keyword/identifier token, lower-cased; comments and whitespace skipped. */
export function firstKeyword(tokens: Token[]): string | undefined {
  for (const t of tokens) {
    if (t.kind === 'keyword' || t.kind === 'identifier') return t.text.toLowerCase();
    if (t.kind !== 'whitespace' && t.kind !== 'comment') return undefined;
  }
  return undefined;
}

const PLSQL_OBJECTS = new Set(['function', 'procedure', 'package', 'trigger', 'type']);

/** True when the statement is a PL/SQL block or unit, so `;` does not end it (only `/` does). */
function isPlsql(tokens: Token[]): boolean {
  const words = tokens.filter((t) => t.kind === 'keyword' || t.kind === 'identifier').map((t) => t.text.toLowerCase());
  const first = words[0];
  if (first === 'begin' || first === 'declare') return true;
  if (first !== 'create') return false;
  let i = 1;
  if (words[i] === 'or' && words[i + 1] === 'replace') i += 2;
  while (words[i] === 'editionable' || words[i] === 'noneditionable') i++;
  return PLSQL_OBJECTS.has(words[i] ?? '');
}

/** True when the `/` token at `start` stands alone on its line. */
function isOwnLine(sql: string, start: number): boolean {
  for (let j = start - 1; j >= 0 && sql[j] !== '\n'; j--) if (!/\s/.test(sql[j]!)) return false;
  for (let j = start + 1; j < sql.length && sql[j] !== '\n'; j++) if (!/\s/.test(sql[j]!)) return false;
  return true;
}

/** Splits a script at `;` and at a `/` alone on its line, outside strings and comments. Pieces are trimmed; empty ones dropped. */
export function splitStatements(sql: string): string[] {
  const tokens = tokenize(sql);
  const out: string[] = [];
  let from = 0;
  let current: Token[] = [];
  const flush = (to: number): void => {
    const piece = sql.slice(from, to).trim();
    if (piece) out.push(piece);
  };
  for (const t of tokens) {
    if (t.kind === 'operator' && t.text === '/' && isOwnLine(sql, t.start)) {
      flush(t.start);
      from = t.end;
      current = [];
    } else if (t.kind === 'punctuation' && t.text === ';' && !isPlsql(current)) {
      flush(t.end - 1);
      from = t.end;
      current = [];
    } else {
      current.push(t);
    }
  }
  flush(sql.length);
  return out;
}
