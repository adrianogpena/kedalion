import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigWriter, preImportCopy, sweepStaleTemps } from "../src";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-config-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("config writer", () => {
  test("writes atomically, restricts the file and leaves no temp file", async () => {
    const restricted: string[] = [];
    const w = createConfigWriter({ restrict: (f) => void restricted.push(f) });
    const file = join(home, "config.json");
    await w.write(file, { a: 1 });
    await w.write(file, { a: 2 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ a: 2 });
    expect(readdirSync(home)).toEqual(["config.json"]);
    expect(restricted).toEqual([file, file]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("retries the rename on EBUSY", async () => {
    let calls = 0;
    const w = createConfigWriter({
      restrict: () => {},
      renameOptions: {
        platform: "win32",
        sleep: async () => {},
        rename: async (from, to) => {
          if (calls++ < 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
          const { renameSync } = await import("node:fs");
          renameSync(from, to);
        },
      },
    });
    const file = join(home, "config.json");
    await w.write(file, { ok: true });
    expect(calls).toBe(3);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ok: true });
  });

  test("sweeps only its own stale temp files", async () => {
    const file = join(home, "config.json");
    const stale = join(home, "config.json.99999.deadbeef.kd-tmp");
    const fresh = join(home, "config.json.99999.cafebabe.kd-tmp");
    const foreign = join(home, "other.json.99999.deadbeef.kd-tmp");
    const other = join(home, "notes.txt");
    for (const f of [stale, fresh, foreign, other]) writeFileSync(f, "x");
    const old = new Date(Date.now() - 10 * 60_000);
    for (const f of [stale, foreign]) utimesSync(f, old, old);
    expect(sweepStaleTemps(file)).toEqual(["config.json.99999.deadbeef.kd-tmp"]);
    await createConfigWriter({ restrict: () => {} }).write(file, {});
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  test("preImportCopy: first copy wins, missing file is a no-op", () => {
    const file = join(home, "config.json");
    expect(preImportCopy(file)).toBe(false);
    writeFileSync(file, "first");
    expect(preImportCopy(file)).toBe(true);
    writeFileSync(file, "second");
    expect(preImportCopy(file)).toBe(false);
    expect(readFileSync(`${file}.pre-import.bak`, "utf8")).toBe("first");
  });
});
