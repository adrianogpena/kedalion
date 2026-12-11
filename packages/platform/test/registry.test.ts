import { describe, expect, test } from "bun:test";
import { deleteKey, deleteValue, getValue, keyExists, parseRegValue, setValue, type RegRunner } from "../src/win/registry";

const query = (rows: string) => `\r\nHKEY_CURRENT_USER\\Software\\X\r\n${rows}\r\n`;

function recorder(result: { code: number; stdout?: string; stderr?: string }) {
  const calls: string[][] = [];
  const run: RegRunner = async (args) => {
    calls.push(args);
    return { code: result.code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  return { calls, run };
}

describe("parseRegValue", () => {
  test("named value", () => {
    expect(parseRegValue(query("    Kedalion    REG_SZ    C:\\Old App\\old.exe --x"), "kedalion")).toBe("C:\\Old App\\old.exe --x");
  });

  test("other value names are not matched", () => {
    expect(parseRegValue(query("    Other    REG_SZ    a"), "Kedalion")).toBeNull();
  });

  test("default value, localized or not", () => {
    expect(parseRegValue(query("    (Default)    REG_SZ    URL:Kedalion"), null)).toBe("URL:Kedalion");
    expect(parseRegValue(query("    <NO NAME>    REG_SZ    cmd"), null)).toBe("cmd");
  });

  test("empty data", () => {
    expect(parseRegValue(query("    URL Protocol    REG_SZ    "), "URL Protocol")).toBe("");
  });

  test("a non-string value is ignored", () => {
    expect(parseRegValue(query("    Kedalion    REG_DWORD    0x1"), "Kedalion")).toBeNull();
  });
});

describe("registry calls", () => {
  test("getValue uses /v or /ve and returns null on failure", async () => {
    const hit = recorder({ code: 0, stdout: query("    N    REG_SZ    v") });
    expect(await getValue("HKCU\\K", "N", hit.run)).toBe("v");
    expect(hit.calls[0]).toEqual(["query", "HKCU\\K", "/v", "N"]);
    const miss = recorder({ code: 1 });
    expect(await getValue("HKCU\\K", null, miss.run)).toBeNull();
    expect(miss.calls[0]).toEqual(["query", "HKCU\\K", "/ve"]);
  });

  test("keyExists follows the exit code", async () => {
    expect(await keyExists("HKCU\\K", recorder({ code: 0 }).run)).toBe(true);
    expect(await keyExists("HKCU\\K", recorder({ code: 1 }).run)).toBe(false);
  });

  test("setValue builds the add command and throws on failure", async () => {
    const ok = recorder({ code: 0 });
    await setValue("HKCU\\K", "N", "d", ok.run);
    await setValue("HKCU\\K", null, "d", ok.run);
    expect(ok.calls).toEqual([
      ["add", "HKCU\\K", "/v", "N", "/d", "d", "/f"],
      ["add", "HKCU\\K", "/ve", "/d", "d", "/f"],
    ]);
    await expect(setValue("HKCU\\K", "N", "d", recorder({ code: 1, stderr: "denied" }).run)).rejects.toThrow("denied");
  });

  test("deletes tolerate absent keys and values only", async () => {
    const missing = recorder({ code: 1, stderr: "ERROR: The system was unable to find the specified registry key or value." });
    await deleteValue("HKCU\\K", "N", missing.run);
    await deleteKey("HKCU\\K", missing.run);
    await expect(deleteKey("HKCU\\K", recorder({ code: 1, stderr: "Access is denied" }).run)).rejects.toThrow("denied");
  });
});
