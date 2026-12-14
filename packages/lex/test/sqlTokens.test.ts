import { describe, expect, test } from 'bun:test';
import { sqlMarkerRanges, sqlTokenize, statementAt, statementRanges } from '../src/index';

describe('sqlTokenize', () => {
  test('splits line breaks, comments and the lone slash, covering the input', () => {
    const sql = "a -- c\r\n/* d */ q'[x]' {0}\r\n/\r\n";
    const tokens = sqlTokenize(sql);
    expect(tokens.map((t) => t.text).join('')).toBe(sql);
    expect(tokens.filter((t) => t.kind !== 'whitespace').map((t) => t.kind)).toEqual([
      'identifier', 'lineComment', 'newline', 'blockComment', 'qquote', 'punctuation', 'number', 'punctuation', 'newline', 'slash', 'newline',
    ]);
  });
});

describe('statementRanges', () => {
  const sql = '-- only a comment\n/\nselect 1 from dual;\n\nselect 2 from dual';

  test('gives ranges and drops comment-only pieces', () => {
    const out = statementRanges(sql);
    expect(out.map((s) => s.text)).toEqual(['select 1 from dual', 'select 2 from dual']);
    for (const s of out) expect(sql.slice(s.from, s.to)).toBe(s.text);
  });

  test('statementAt takes the one at the offset, else the one above', () => {
    expect(statementAt(sql, sql.indexOf('select 2') + 1)?.text).toBe('select 2 from dual');
    expect(statementAt(sql, sql.indexOf('\n\n') + 1)?.text).toBe('select 1 from dual');
  });
});

describe('sqlMarkerRanges', () => {
  test('orders marker, fragment and param', () => {
    expect(sqlMarkerRanges('/*%JS=result = true%*/ a = {0}').map((r) => r.kind)).toEqual(['marker', 'fragment', 'param']);
  });
});
