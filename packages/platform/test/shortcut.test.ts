import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appUserModelKey, createShortcut, guidBytes, propVariantString, wide } from "../src/win/shortcut";

describe("shortcut helpers", () => {
  test("guidBytes lays out the first groups little-endian", () => {
    expect([...guidBytes("{00021401-0000-0000-C000-000000000046}")]).toEqual([
      0x01, 0x14, 0x02, 0x00, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46,
    ]);
  });

  test("guidBytes rejects a malformed guid", () => {
    expect(() => guidBytes("nope")).toThrow("bad guid");
  });

  test("wide is NUL-terminated UTF-16LE", () => {
    expect([...wide("ab")]).toEqual([0x61, 0, 0x62, 0, 0, 0]);
  });

  test("the property key is the AppUserModelId (pid 5)", () => {
    const key = appUserModelKey();
    expect(key.length).toBe(20);
    expect(key.readUInt32LE(0)).toBe(0x9f4c2855);
    expect(key.readUInt32LE(16)).toBe(5);
  });

  test("the property variant is a VT_LPWSTR", () => {
    const v = propVariantString(0x1234);
    expect(v.readUInt16LE(0)).toBe(31);
    expect(Number(v.readBigUInt64LE(8))).toBe(0x1234);
  });
});

describe("createShortcut", () => {
  test.skipIf(process.platform !== "win32")("writes a .lnk into a temp folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "kedalion-lnk-"));
    try {
      const path = join(dir, "Test.lnk");
      createShortcut({ path, target: process.execPath, args: '"x"', appUserModelId: "Kedalion.Test", description: "t" });
      expect(statSync(path).size).toBeGreaterThan(100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")("refuses off Windows", () => {
    expect(() => createShortcut({ path: "x.lnk", target: "y" })).toThrow("only written on Windows");
  });
});
