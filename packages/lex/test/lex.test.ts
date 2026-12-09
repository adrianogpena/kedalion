import { describe, expect, test } from 'bun:test';
import { BUILTIN_FUNCTIONS, firstKeyword, functionCalls, nonBuiltinCalls, splitStatements, tokenize, type TokenKind } from '../src/index';

const sig = (sql: string): [TokenKind, string][] =>
  tokenize(sql)
    .filter((t) => t.kind !== 'whitespace')
    .map((t) => [t.kind, t.text]);

const tokenCases: [string, string, [TokenKind, string][]][] = [
  ['q-quote brackets', "select q'[it's ]' from dual", [['keyword', 'select'], ['string', "q'[it's ]'"], ['keyword', 'from'], ['identifier', 'dual']]],
  ['q-quote bang', "q'!a'b!'", [['string', "q'!a'b!'"]]],
  ['national string', "N'abc'", [['string', "N'abc'"]]],
  ['escaped quote', "'it''s'", [['string', "'it''s'"]]],
  ['block comment is not nested', '/* a /* b */ c */', [['comment', '/* a /* b */'], ['identifier', 'c'], ['operator', '*'], ['operator', '/']]],
  ['line comment at end of input', 'select 1 -- tail', [['keyword', 'select'], ['number', '1'], ['comment', '-- tail']]],
  ['bind name and number', 'a = :name and b = :1', [['identifier', 'a'], ['operator', '='], ['bind', ':name'], ['keyword', 'and'], ['identifier', 'b'], ['operator', '='], ['bind', ':1']]],
  ['double colon is not a bind', 'a::b', [['identifier', 'a'], ['operator', '::'], ['identifier', 'b']]],
  ['assignment is not a bind', 'x := 1', [['identifier', 'x'], ['operator', ':='], ['number', '1']]],
  ['quoted identifier', 'select "Quoted ""Ident""" from t', [['keyword', 'select'], ['quotedIdentifier', '"Quoted ""Ident"""'], ['keyword', 'from'], ['identifier', 't']]],
  ['exponent number', '1e3 + 1E-2', [['number', '1e3'], ['operator', '+'], ['number', '1E-2']]],
  ['leading dot number', '.5', [['number', '.5']]],
  ['range dots', '1..2', [['number', '1'], ['operator', '..'], ['number', '2']]],
  ['unterminated string', "'abc", [['string', "'abc"]]],
];

describe('tokenize', () => {
  test.each(tokenCases)('%s', (_name, sql, expected) => {
    expect(sig(sql)).toEqual(expected);
  });

  test('offsets cover the input exactly', () => {
    const sql = "select q'[a]', :b, \"X\" -- c\nfrom t /* d */";
    const tokens = tokenize(sql);
    expect(tokens.map((t) => t.text).join('')).toBe(sql);
    for (const t of tokens) expect(sql.slice(t.start, t.end)).toBe(t.text);
  });
});

describe('WITH FUNCTION detection', () => {
  test.each([
    ['with function f return number is begin return 1; end; select f from dual', ['with', 'function']],
    ['/* c */ WITH PROCEDURE p is begin null; end; select 1 from dual', ['with', 'procedure']],
    ['with t as (select 1 x from dual) select x from t', ['with', 't']],
  ])('%s', (sql, expected) => {
    const words = tokenize(sql).filter((t) => t.kind === 'keyword' || t.kind === 'identifier');
    expect(words.slice(0, 2).map((t) => t.text.toLowerCase())).toEqual(expected);
  });
});

describe('firstKeyword', () => {
  test.each([
    ['  -- c\n /* d */ Select 1 from dual', 'select'],
    ['WITH x as (select 1 from dual) select * from x', 'with'],
    ['', undefined],
    ['(select 1 from dual)', undefined],
  ])('%j', (sql, expected) => {
    expect(firstKeyword(tokenize(sql))).toBe(expected);
  });
});

describe('functionCalls', () => {
  test.each([
    ['select upper(a), my_fn(b) from t', ['UPPER', 'MY_FN']],
    ['select pkg.fn(1), s.pkg.fn2 (2) from dual', ['PKG.FN', 'S.PKG.FN2']],
    ['select "My"."Fn"(1) from dual', ['My.Fn']],
    ['insert into t (a, b) values (1, 2)', []],
    ['select a from t where a in (1, 2)', []],
    ["select 'f(x)' /* g(y) */ from dual", []],
    ["select sys_context('userenv', 'x') from dual", ['SYS_CONTEXT']],
  ])('%s', (sql, expected) => {
    expect(functionCalls(tokenize(sql))).toEqual(expected);
  });

  test('builtin table and non-builtin filter', () => {
    for (const f of ['SYSDATE', 'SYSTIMESTAMP', 'USER', 'SYS_CONTEXT', 'NVL', 'TO_CHAR', 'COUNT']) expect(BUILTIN_FUNCTIONS.has(f)).toBe(true);
    expect(nonBuiltinCalls(tokenize('select nvl(a, 1), pkg.fn(a), my_fn(b), count(*) from t'))).toEqual(['PKG.FN', 'MY_FN']);
  });
});

describe('splitStatements', () => {
  test.each([
    ['select 1 from dual; select 2 from dual;', ['select 1 from dual', 'select 2 from dual']],
    ["select ';' from dual; select 2 from dual", ["select ';' from dual", 'select 2 from dual']],
    ['select 1 -- a;b\nfrom dual; /* ; */ select 2 from dual', ['select 1 -- a;b\nfrom dual', '/* ; */ select 2 from dual']],
    ['select 1 from dual\n/\nselect 2 from dual\n/\n', ['select 1 from dual', 'select 2 from dual']],
    ['begin\n  null;\n  null;\nend;\n/\nselect 1 from dual;', ['begin\n  null;\n  null;\nend;', 'select 1 from dual']],
    ['create or replace procedure p is begin null; end;\n/', ['create or replace procedure p is begin null; end;']],
    ['select 4 / 2 from dual', ['select 4 / 2 from dual']],
    ['', []],
  ])('%j', (sql, expected) => {
    expect(splitStatements(sql)).toEqual(expected);
  });
});
