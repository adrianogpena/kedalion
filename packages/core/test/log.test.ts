import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLog } from "../src/log";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "kd-log-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("line format, level filter and redaction", () => {
  const dir = tmp();
  const log = createLog({ dir, level: "info", now: () => new Date("2026-12-09T10:00:00.000Z") });
  log.redactor.addSecret("hunter2-secret");
  const m = log("core");
  m.debug("hidden");
  m.warn("pw hunter2-secret");
  m.error("boom");
  const lines = readFileSync(log.file, "utf8").trimEnd().split("\n");
  expect(lines).toEqual(["2026-12-09T10:00:00.000Z WARN core pw ***", "2026-12-09T10:00:00.000Z ERROR core boom"]);
});

test("rotation keeps 5 files", () => {
  const dir = tmp();
  const log = createLog({ dir, level: "debug", maxBytes: 200 });
  const m = log("mod");
  for (let i = 0; i < 100; i++) m.info(`message number ${i} ${"x".repeat(40)}`);
  for (const n of [1, 2, 3, 4]) expect(existsSync(`${log.file}.${n}`)).toBe(true);
  expect(existsSync(`${log.file}.5`)).toBe(false);
  expect(readFileSync(log.file, "utf8")).toContain("message number 99");
});

test("foreground mirrors to console", () => {
  const seen: string[] = [];
  const log = createLog({ dir: tmp(), level: "info", foreground: true, console: (l) => seen.push(l) });
  log("a").info("hi");
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatch(/^\S+ INFO a hi$/);
});
