import { describe, expect, test } from 'bun:test';
import { maskSql } from '../src/index';

const cases: [string, string][] = [
  ['create user bob identified by s3cret default tablespace users', 'create user bob identified by *** default tablespace users'],
  [`ALTER USER bob IDENTIFIED BY "p@ss word" replace "old pw"`, 'ALTER USER bob IDENTIFIED BY *** replace ***'],
  ["create user bob identified by 'it''s'", 'create user bob identified by ***'],
  ["create database link l connect to u identified by pw using 'tns'", "create database link l connect to u identified by *** using 'tns'"],
  ['connect scott/tiger@db', 'connect scott/***@db'],
  ['select 1 from dual', 'select 1 from dual'],
];

describe('maskSql', () => {
  for (const [input, expected] of cases) {
    test(input, () => expect(maskSql(input)).toBe(expected));
  }
});
