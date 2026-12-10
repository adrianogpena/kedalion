import { describe, expect, test } from "bun:test";
import { approvalKey } from "@kedalion/core/approvals";
import { createClaudeCommand } from "../../src/ext/g9";

function make(opts: { platform: NodeJS.Platform; found?: Record<string, string>; files?: Record<string, string>; configured?: string; args?: string[]; approved?: string[] }) {
  const calls: string[] = [];
  const cmd = createClaudeCommand({
    settings: () => ({ claudeCommand: opts.configured ?? "", claudeArgs: opts.args ?? [] }),
    isApproved: (k) => (opts.approved ?? []).includes(k),
    where: async (n) => {
      calls.push(n);
      return opts.found?.[n] ?? null;
    },
    exists: (p) => p in (opts.files ?? {}),
    readText: (p) => opts.files?.[p],
    platform: opts.platform,
  });
  return { cmd, calls };
}

describe("createClaudeCommand", () => {
  test("non-Windows uses plain claude without where", async () => {
    const { cmd, calls } = make({ platform: "linux" });
    expect(await cmd.argv()).toEqual(["claude"]);
    expect(await cmd.available()).toBe(true);
    expect(calls).toEqual([]);
  });

  test("Windows prefers claude.exe", async () => {
    const { cmd, calls } = make({ platform: "win32", found: { "claude.exe": "C:\\bin\\claude.exe", "claude.cmd": "C:\\n\\claude.cmd" } });
    expect(await cmd.argv()).toEqual(["C:\\bin\\claude.exe"]);
    expect(calls).toEqual(["claude.exe"]);
  });

  test("shim resolves to the native bin of the package", async () => {
    const dir = "C:\\n";
    const pkg = `${dir}\\node_modules\\@anthropic-ai\\claude-code`;
    const { cmd } = make({
      platform: "win32",
      found: { "claude.cmd": `${dir}\\claude.cmd` },
      files: { [`${pkg}\\package.json`]: JSON.stringify({ bin: { claude: "bin/claude.exe" } }), [`${pkg}\\bin\\claude.exe`]: "" },
    });
    const argv = await cmd.argv();
    expect(argv).toHaveLength(1);
    expect(argv[0]).toMatch(/claude\.exe$/);
  });

  test("shim without native bin goes through cmd.exe /c", async () => {
    const { cmd } = make({ platform: "win32", found: { "claude.cmd": "C:\\n\\claude.cmd" } });
    expect(await cmd.argv()).toEqual(["cmd.exe", "/c", "C:\\n\\claude.cmd"]);
    expect(cmd.peek()?.available).toBe(true);
  });

  test("nothing found is a marked guess", async () => {
    const { cmd } = make({ platform: "win32" });
    expect(await cmd.argv()).toEqual(["claude.exe"]);
    expect(await cmd.available()).toBe(false);
  });

  test("an approved configured command wins, .cmd goes through the interpreter on Windows", async () => {
    const set = "C:\\tools\\mine.cmd";
    const { cmd } = make({ platform: "win32", configured: set, approved: [approvalKey.claudeCommand(set)] });
    expect(await cmd.argv()).toEqual(["cmd.exe", "/c", set]);
  });

  test("an unapproved configured command is ignored", async () => {
    const { cmd } = make({ platform: "linux", configured: "/opt/x/claude" });
    expect(await cmd.argv()).toEqual(["claude"]);
  });

  test("extra args count only when approved", () => {
    const args = ["--model", "opus"];
    expect(make({ platform: "linux", args }).cmd.extraArgs()).toEqual([]);
    expect(make({ platform: "linux", args, approved: [approvalKey.claudeArgs(args)] }).cmd.extraArgs()).toEqual(args);
  });

  test("peek is empty until resolved and again after invalidate", async () => {
    const { cmd } = make({ platform: "linux" });
    expect(cmd.peek()).toBeUndefined();
    await cmd.argv();
    expect(cmd.peek()?.argv).toEqual(["claude"]);
    cmd.invalidate();
    expect(cmd.peek()).toBeUndefined();
  });
});
