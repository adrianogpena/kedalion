import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, PlatformError } from "../src/vault";
import { restrict } from "../src/fileperms";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-vault-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const win = process.platform === "win32";

describe("vault", () => {
  test.skipIf(!win)("DPAPI round trip", async () => {
    const v = createVault({ home, mode: "dpapi" });
    await v.set("conn:a", "pässword");
    expect(await v.get("conn:a")).toBe("pässword");
    expect(await createVault({ home, mode: "dpapi" }).get("conn:a")).toBe("pässword");
    const file = JSON.parse(readFileSync(join(home, "vault.dat"), "utf8"));
    expect(file.version).toBe(1);
    expect(file.items["conn:a"]).not.toContain("ssword");
    expect(v.values()).toContain("pässword");
    await v.remove("conn:a");
    expect(await v.get("conn:a")).toBeUndefined();
  });

  test.skipIf(!win)("corrupt blob gives secretUnreadable", async () => {
    writeFileSync(join(home, "vault.dat"), JSON.stringify({ version: 1, items: { x: Buffer.from("garbage").toString("base64") } }));
    const err = await createVault({ home, mode: "dpapi" }).get("x").catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.code).toBe("secretUnreadable");
    expect(err.message).toBe("A stored secret could not be decrypted.");
    expect(err.detail).toBe("x");
  });

  test("file fallback round trip", async () => {
    const v = createVault({ home, mode: "file" });
    await v.set("tok", "abc123");
    expect(await createVault({ home, mode: "file" }).get("tok")).toBe("abc123");
    expect(await v.get("missing")).toBeUndefined();
    expect(v.available()).toBe(true);
  });

  test("invalid ref throws", async () => {
    const v = createVault({ home, mode: "file" });
    await expect(v.get("bad ref")).rejects.toThrow("secretStore: invalid ref");
    await expect(v.set("a/b", "x")).rejects.toThrow("secretStore: invalid ref");
  });

  test("invalid file is moved aside", async () => {
    writeFileSync(join(home, "vault.dat"), "{nope");
    const v = createVault({ home, mode: "file" });
    expect(await v.get("a")).toBeUndefined();
  });
});

describe("fileperms", () => {
  test("icacls is called with argv and leaves only the user", () => {
    let argv: string[] = [];
    restrict("C:/x/vault.dat", {
      platform: "win32",
      user: () => "me",
      spawn: (a) => {
        argv = a;
        return { exitCode: 0, stderr: "" };
      },
    });
    expect(argv).toEqual(["icacls", "C:/x/vault.dat", "/inheritance:r", "/grant:r", "me:F"]);
  });

  test.skipIf(!win)("real icacls output lists only the user", async () => {
    const file = join(home, "f.txt");
    writeFileSync(file, "x");
    restrict(file);
    const p = Bun.spawnSync(["icacls", file]);
    const out = p.stdout.toString();
    const entries = out.split("\n").filter((l) => /:\(/.test(l) || /\):/.test(l) || /\(F\)/.test(l));
    expect(entries.length).toBe(1);
    expect(entries[0]!.toLowerCase()).toContain(require("node:os").userInfo().username.toLowerCase());
  });

  test.skipIf(win)("chmod 600", () => {
    const file = join(home, "f.txt");
    writeFileSync(file, "x");
    restrict(file);
    expect(require("node:fs").statSync(file).mode & 0o777).toBe(0o600);
  });
});
