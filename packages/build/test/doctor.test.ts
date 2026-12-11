import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreMigration1 } from "@kedalion/core";
import { openDb, openReadOnly } from "@kedalion/platform/sqlite";
import { runDoctor } from "../src/doctor";
import { CHECKS } from "../src/doctor/checks";
import type { DoctorPorts } from "../src/doctor/ports";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function setup(over: Partial<DoctorPorts> = {}) {
  const home = mkdtempSync(join(tmpdir(), "kd-doctor-"));
  dirs.push(home);
  const root = join(home, "repo");
  mkdirSync(join(root, "packages", "agents", "src", "indexer"), { recursive: true });
  writeFileSync(join(root, "packages", "agents", "src", "indexer", "worker.ts"), "");
  const ports: DoctorPorts = {
    platform: "win32",
    home,
    root,
    bunVersion: "1.3.0",
    now: () => Date.now(),
    run: async (cmd) => `${cmd} 1.0`,
    exists: (p) => existsSync(p),
    readText: (p) => (existsSync(p) ? readFileSync(p, "utf8") : undefined),
    mtimeMs: () => undefined,
    processAlive: () => false,
    openReadOnly,
    registryValue: async () => "120.0.1",
    registryKeyExists: async () => true,
    browserPath: () => "C:/edge.exe",
    startMenuDir: join(home, "menu"),
    ...over,
  };
  mkdirSync(ports.startMenuDir, { recursive: true });
  writeFileSync(join(ports.startMenuDir, "Kedalion.lnk"), "");
  return { home, ports };
}

function seedDb(home: string, rows: Record<string, string>) {
  const db = openDb(join(home, "kedalion.db"));
  coreMigration1.up(db);
  for (const [k, v] of Object.entries(rows)) db.run("insert into app_state (key, value) values (?, ?)", [k, v]);
  db.close();
}

async function run(ports: DoctorPorts) {
  const lines: string[] = [];
  const code = await runDoctor(ports, (l) => lines.push(l));
  return { code, lines };
}

describe("doctor", () => {
  test("all fine: one line per check, exit 0", async () => {
    const { ports } = setup();
    const { code, lines } = await run(ports);
    expect(code).toBe(0);
    expect(lines).toHaveLength(CHECKS.length);
    expect(lines.every((l) => l.startsWith("OK"))).toBe(true);
  });

  test("optional tools missing stay OK, required ones fail", async () => {
    const { ports } = setup({ run: async (cmd) => (cmd === "gh" || cmd === "podman" || cmd === "docker" ? null : `${cmd} 1`) });
    expect((await run(ports)).code).toBe(0);
    const noGit = await run({ ...ports, run: async (cmd) => (cmd === "git" ? null : "x") });
    expect(noGit.code).toBe(1);
    expect(noGit.lines.some((l) => l.startsWith("FAIL") && l.includes("git"))).toBe(true);
  });

  test("a missing claude or kubectl warns and keeps exit 0", async () => {
    const { ports } = setup({ run: async (cmd) => (cmd === "claude" || cmd === "kubectl" ? null : "x") });
    const { code, lines } = await run(ports);
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith("WARN"))).toHaveLength(2);
  });

  test("missing WebView2 fails on Windows", async () => {
    const { ports } = setup({ registryValue: async () => null });
    expect((await run(ports)).code).toBe(1);
  });

  test("a skipped import and an unclean stop warn", async () => {
    const { home, ports } = setup();
    seedDb(home, { "import.pending": "1", "import.attempts": "2", "shutdown.clean": "false", unclean_count: "1" });
    const { code, lines } = await run(ports);
    expect(code).toBe(0);
    expect(lines.find((l) => l.includes("import:"))).toStartWith("WARN");
    expect(lines.find((l) => l.includes("last crash:"))).toStartWith("WARN");
  });

  test("a dead pid in instance.json and a missing registration warn", async () => {
    const { home, ports } = setup({ registryKeyExists: async () => false });
    writeFileSync(join(home, "instance.json"), JSON.stringify({ pid: 99999, port: 27699, secret: "s" }));
    const { code, lines } = await run(ports);
    expect(code).toBe(0);
    expect(lines.find((l) => l.includes("stale files:"))).toStartWith("WARN");
    expect(lines.find((l) => l.includes("toasts:"))).toStartWith("WARN");
  });

  test("it changes nothing in the home", async () => {
    const { home, ports } = setup();
    seedDb(home, { "shutdown.clean": "true" });
    const before = readFileSync(join(home, "kedalion.db"));
    await run(ports);
    expect(readFileSync(join(home, "kedalion.db")).equals(before)).toBe(true);
  });

  test("a throwing check is a FAIL line", async () => {
    const { ports } = setup();
    const lines: string[] = [];
    const code = await runDoctor(ports, (l) => lines.push(l), [
      () => {
        throw new Error("boom");
      },
    ]);
    expect(code).toBe(1);
    expect(lines[0]).toContain("boom");
  });
});
