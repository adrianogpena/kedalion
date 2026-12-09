import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, writeJson } from "../src/json-file";
import { renameWithRetry } from "../src/rename-retry";
import { appHome } from "../src/paths";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kd-json-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("writeJson", () => {
  test("atomic, formatted, parent created, no temp left", async () => {
    const file = join(dir, "a", "b.json");
    await writeJson(file, { x: 1 });
    expect(readFileSync(file, "utf8")).toBe('{\n  "x": 1\n}\n');
    expect(readdirSync(join(dir, "a"))).toEqual(["b.json"]);
  });

  test("FIFO per path", async () => {
    const file = join(dir, "q.json");
    await Promise.all([1, 2, 3, 4, 5].map((n) => writeJson(file, { n })));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ n: 5 });
  });

  test("failed write is reported and does not block the next", async () => {
    const file = join(dir, "f.json");
    const bad = writeJson(file, 1n);
    const good = writeJson(file, { ok: true });
    await expect(bad).rejects.toThrow();
    await good;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual(["f.json"]);
  });

  test("sweeps only its own stale temps", async () => {
    const file = join(dir, "s.json");
    const own = `${file}.${process.pid}.deadbeef.kd-tmp`;
    const other = `${file}.${process.pid + 1}.deadbeef.kd-tmp`;
    const unrelated = join(dir, "x.json.kd-tmp");
    for (const f of [own, other, unrelated]) writeFileSync(f, "");
    await writeJson(file, {});
    expect(existsSync(own)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  test("temp is removed when the rename fails", async () => {
    const file = join(dir, "r.json");
    await expect(
      writeJson(file, {}, { renameOptions: { platform: "linux", rename: async () => Promise.reject(new Error("boom")) } }),
    ).rejects.toThrow("boom");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("readJson", () => {
  test("missing is undefined", async () => {
    expect(await readJson(join(dir, "none.json"))).toBeUndefined();
  });

  test("directory throws", async () => {
    await expect(readJson(dir)).rejects.toThrow();
  });

  test("unparsable is moved aside and logged", async () => {
    const file = join(dir, "c.json");
    writeFileSync(file, "{nope");
    const logs: string[] = [];
    expect(await readJson(file, undefined, (m) => logs.push(m))).toBeUndefined();
    const names = readdirSync(dir);
    expect(names.length).toBe(1);
    expect(names[0]).toMatch(/^c\.json\.corrupt-\d+$/);
    expect(logs[0]).toBe(`Unreadable JSON file moved aside: ${file} -> ${join(dir, names[0]!)}`);
  });

  test("rejected by accept is moved aside", async () => {
    const file = join(dir, "d.json");
    writeFileSync(file, '{"a":1}');
    const accept = (v: unknown): v is { b: number } => typeof v === "object" && v !== null && "b" in v;
    expect(await readJson(file, accept, () => {})).toBeUndefined();
    expect(readdirSync(dir)[0]).toMatch(/^d\.json\.corrupt-/);
  });
});

describe("renameWithRetry", () => {
  test("retries EBUSY three times then succeeds", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const rename = async () => {
      if (++calls <= 3) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    await renameWithRetry(join(dir, "a"), join(dir, "b"), { platform: "win32", rename, sleep: async (ms) => void sleeps.push(ms) });
    expect(calls).toBe(4);
    expect(sleeps).toEqual([10, 20, 30]);
  });

  test("one attempt off Windows", async () => {
    let calls = 0;
    const rename = async () => {
      calls++;
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    await expect(renameWithRetry("a", "b", { platform: "linux", rename })).rejects.toThrow("busy");
    expect(calls).toBe(1);
  });

  test("stops when the target is a folder", async () => {
    let calls = 0;
    const rename = async () => {
      calls++;
      throw Object.assign(new Error("perm"), { code: "EPERM" });
    };
    await expect(renameWithRetry(join(dir, "a"), dir, { platform: "win32", rename, sleep: async () => {} })).rejects.toThrow("perm");
    expect(calls).toBe(1);
  });
});

describe("paths", () => {
  test("KEDALION_HOME overrides", () => {
    expect(appHome({ KEDALION_HOME: "X:/k" })).toBe("X:/k");
    expect(appHome({})).toMatch(/\.kedalion$/);
  });
});
