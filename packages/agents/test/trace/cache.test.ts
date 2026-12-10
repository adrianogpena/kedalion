import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTraceCache, readTraceFull } from "../../src/ext/g7";

const root = mkdtempSync(join(tmpdir(), "kedalion-trace-cache-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const line = (t: string) => `${JSON.stringify({ type: "user", cwd: "/w", message: { content: t } })}\n`;
const file = (name: string, text: string) => {
  const p = join(root, name);
  writeFileSync(p, text);
  return p;
};

test("readTraceFull reads steps and cwd; a missing file gives no steps", () => {
  const p = file("a.jsonl", line("hello"));
  expect(readTraceFull(p)).toMatchObject({ cwd: "/w", steps: [{ kind: "user", label: "hello" }] });
  expect(readTraceFull(join(root, "missing.jsonl"))).toEqual({ steps: [] });
});

test("cache serves the same parse until the file changes", () => {
  const cache = createTraceCache();
  const p = file("b.jsonl", line("one"));
  const first = cache.get(p);
  expect(cache.get(p)).toBe(first);
  writeFileSync(p, line("one") + line("two"));
  utimesSync(p, new Date(), new Date(Date.now() + 5000));
  expect(cache.get(p).steps.length).toBe(2);
});

test("LRU evicts the least recently used past the byte cap", () => {
  const a = file("c1.jsonl", line("a".repeat(100)));
  const b = file("c2.jsonl", line("b".repeat(100)));
  const c = file("c3.jsonl", line("c".repeat(100)));
  const size = line("a".repeat(100)).length;
  const cache = createTraceCache(size * 2 + 10);
  const ra = cache.get(a);
  const rb = cache.get(b);
  expect(cache.get(a)).toBe(ra);
  cache.get(c);
  expect(cache.get(a)).toBe(ra);
  expect(cache.get(b)).not.toBe(rb);
});
