import { describe, expect, test } from 'bun:test';
import { destructiveStatements } from '../src/index';

const cases: [string, string[]][] = [
  ['DROP TABLE t', ['DROP TABLE t']],
  ['delete from t where id in (select 1 from dual)', []],
  ['delete from t where (a = 1)', []],
  ['delete from t', ['delete from t']],
  ['update t set a = (select 1 from x where y = 1)', ['update t set a = (select 1 from x where y = 1)']],
  ["update t set a = 'where'", ["update t set a = 'where'"]],
  ['alter table t drop column c', ['alter table t drop column c']],
  ['alter table t add c int', []],
  ['insert into t values (1)', []],
  ['select * from t for update', []],
  ['begin delete from t; commit; end;', ['delete from t']],
  ['begin if x then update t set a = 1 where b = 2; end if; end;', []],
  ["begin execute immediate 'drop table t'; end;", ["execute immediate ''"]],
  ['-- drop table t\nselect 1 from dual', []],
];

describe('destructiveStatements', () => {
  for (const [input, expected] of cases) {
    test(input, () => expect(destructiveStatements(input)).toEqual(expected));
  }
});
