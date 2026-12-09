export type TokenKind =
  | 'keyword'
  | 'identifier'
  | 'quotedIdentifier'
  | 'string'
  | 'number'
  | 'operator'
  | 'punctuation'
  | 'comment'
  | 'bind'
  | 'whitespace';

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

export const KEYWORDS: ReadonlySet<string> = new Set(
  `ACCESS ADD ALL ALTER AND ANY AS ASC AUDIT BETWEEN BY CASE CHAR CHECK CLUSTER COLUMN COMMENT COMMIT COMPRESS CONNECT CREATE
CURRENT DECLARE DATE DECIMAL DEFAULT DELETE DESC DISTINCT DROP ELSE ELSIF END EXCEPTION EXCLUSIVE EXISTS FETCH FILE FLOAT FOR FROM
FULL FUNCTION GRANT GROUP HAVING IDENTIFIED IMMEDIATE IN INCREMENT INDEX INITIAL INNER INSERT INTEGER INTERSECT INTO IS JOIN KEEP
LEFT LEVEL LIKE LOCK LONG LOOP MAXEXTENTS MERGE MINUS MLSLABEL MODE MODIFY NATURAL NOAUDIT NOCOMPRESS NOT NOWAIT NULL NUMBER OF
OFFLINE ON ONLINE OPTION OR ORDER OUTER OVER PACKAGE PCTFREE PRIOR PROCEDURE PUBLIC RAW RENAME RESOURCE RETURN RETURNING REVOKE
RIGHT ROW ROWID ROWNUM ROWS SAMPLE SELECT SESSION SET SHARE SIZE SMALLINT START SUCCESSFUL SYNONYM TABLE THEN TO TRIGGER TYPE UID
UNION UNIQUE UPDATE USER USING VALIDATE VALUES VARCHAR VARCHAR2 VIEW WHEN WHENEVER WHERE WITH BEGIN WHILE`
    .split(/\s+/)
    .filter(Boolean)
    .map((k) => k.toLowerCase()),
);

const CLOSERS: Record<string, string> = { '[': ']', '{': '}', '(': ')', '<': '>' };
const OPERATORS2 = ['||', '<=', '>=', '<>', '!=', '^=', '~=', ':=', '=>', '..', '**', '<<', '>>', '::'];
const OPERATORS1 = '+-*/=<>!^~%|:';
const PUNCTUATION = '(),;.@';

const isIdentStart = (c: string): boolean => /[\p{L}_]/u.test(c);
const isIdentPart = (c: string): boolean => /[\p{L}\p{N}_$#]/u.test(c);
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isSpace = (c: string): boolean => /\s/.test(c);

function quotedEnd(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === quote) {
      if (text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return text.length;
}

function qQuoteEnd(text: string, quoteAt: number): number {
  const open = text[quoteAt + 1]!;
  const close = CLOSERS[open] ?? open;
  const end = text.indexOf(close + "'", quoteAt + 2);
  return end < 0 ? text.length : end + 2;
}

function numberEnd(text: string, start: number): number {
  let i = start;
  while (isDigit(text[i])) i++;
  if (text[i] === '.' && text[i + 1] !== '.') {
    i++;
    while (isDigit(text[i])) i++;
  }
  if (text[i] === 'e' || text[i] === 'E') {
    let j = i + 1;
    if (text[j] === '+' || text[j] === '-') j++;
    if (isDigit(text[j])) {
      while (isDigit(text[j])) j++;
      i = j;
    }
  }
  if (/[fFdD]/.test(text[i] ?? '') && !isIdentPart(text[i + 1] ?? ' ')) i++;
  return i;
}

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i]!;
    const next = sql[i + 1];
    let kind: TokenKind;
    let end: number;
    if (isSpace(c)) {
      kind = 'whitespace';
      end = i + 1;
      while (end < n && isSpace(sql[end]!)) end++;
    } else if (c === '-' && next === '-') {
      kind = 'comment';
      end = i + 2;
      while (end < n && sql[end] !== '\n') end++;
    } else if (c === '/' && next === '*') {
      kind = 'comment';
      const close = sql.indexOf('*/', i + 2);
      end = close < 0 ? n : close + 2;
    } else if (c === "'") {
      kind = 'string';
      end = quotedEnd(sql, i, "'");
    } else if (c === '"') {
      kind = 'quotedIdentifier';
      end = quotedEnd(sql, i, '"');
    } else if (isDigit(c) || (c === '.' && isDigit(next))) {
      kind = 'number';
      end = numberEnd(sql, i);
    } else if (isIdentStart(c)) {
      end = i + 1;
      while (end < n && isIdentPart(sql[end]!)) end++;
      const lower = sql.slice(i, end).toLowerCase();
      if ((lower === 'q' || lower === 'nq') && sql[end] === "'" && end + 1 < n && !isSpace(sql[end + 1]!)) {
        kind = 'string';
        end = qQuoteEnd(sql, end);
      } else if ((lower === 'n' || lower === 'u') && sql[end] === "'") {
        kind = 'string';
        end = quotedEnd(sql, end, "'");
      } else {
        kind = KEYWORDS.has(lower) ? 'keyword' : 'identifier';
      }
    } else if (c === ':' && next === ':') {
      kind = 'operator';
      end = i + 2;
    } else if (c === ':' && next !== undefined && isIdentPart(next)) {
      kind = 'bind';
      end = i + 2;
      while (end < n && isIdentPart(sql[end]!)) end++;
    } else if (OPERATORS2.includes(c + (next ?? ''))) {
      kind = 'operator';
      end = i + 2;
    } else if (OPERATORS1.includes(c)) {
      kind = 'operator';
      end = i + 1;
    } else if (PUNCTUATION.includes(c)) {
      kind = 'punctuation';
      end = i + 1;
    } else {
      kind = 'operator';
      end = i + 1;
    }
    tokens.push({ kind, text: sql.slice(i, end), start: i, end });
    i = end;
  }
  return tokens;
}
