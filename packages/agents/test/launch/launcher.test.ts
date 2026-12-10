import { describe, expect, test } from "bun:test";
import { launchers } from "@kedalion/terminal";
import type { LaunchStore } from "../../src/ext/g5";
import {
  claudeEnv,
  createClaudeCommand,
  createClaudeLauncher,
  createLaunchPreparer,
  createPendingLaunches,
  type ClaudeCommand,
} from "../../src/ext/g9";
import type { AgentAccount } from "../../src/types";

const DEFAULT: AgentAccount = { id: ".claude", dir: "C:\\u\\.claude", label: ".claude", email: null, isDefault: true, pending: false };
const WORK: AgentAccount = { id: ".claude-work", dir: "C:\\u\\.claude-work", label: "work", email: null, isDefault: false, pending: false };
const LID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222222";

function fakeCommand(argv: string[], available = true, extra: string[] = []): ClaudeCommand {
  return { argv: async () => argv, extraArgs: () => extra, available: async () => available, invalidate() {}, peek: () => ({ argv, available }) };
}

function setup(command = fakeCommand(["claude"]), mcp: string | string[] | undefined = undefined) {
  const inserted: unknown[] = [];
  const pending = createPendingLaunches();
  const entry = createClaudeLauncher({
    accounts: () => [DEFAULT, WORK],
    command,
    mcpConfig: () => mcp,
    mcpToken: () => "tok",
    pending,
    launches: { insert: (r: unknown) => inserted.push(r) } as unknown as LaunchStore,
    now: () => 1234,
    env: () => ({ PATH: "p", CLAUDECODE: "1", claude_code_sse_port: "9", KEDALION_SESSION_ID: "old", CLAUDE_CONFIG_DIR: "x" }),
  });
  return { entry, pending, inserted, reg: launchers({ claude: entry.launcher }) };
}

const args = (over: Record<string, unknown> = {}) => ({ account: ".claude", launchId: LID, sessionId: SID, resume: false, ...over });
const put = (pending: ReturnType<typeof createPendingLaunches>, over = {}) =>
  pending.put({ launchId: LID, account: ".claude", cwd: "C:\\proj", sessionId: SID, ...over });

describe("claude launcher", () => {
  test("kind and label", () => {
    const { entry } = setup();
    expect(entry.kind).toBe("claude");
    expect(entry.launcher.label).toBe("Claude");
  });

  test("parse rejects unknown account, bad ids and non-boolean resume", () => {
    const { entry } = setup();
    const p = entry.launcher.parse;
    expect(p(args())).toEqual(args());
    expect(p(args({ account: "nope" }))).toBeNull();
    expect(p(args({ launchId: "x" }))).toBeNull();
    expect(p(args({ sessionId: "a..b" }))).toBeNull();
    expect(p(args({ sessionId: "-x" }))).toBeNull();
    expect(p(args({ sessionId: "--resume" }))).toBeNull();
    expect(p(args({ resume: "yes" }))).toBeNull();
    expect(p(null)).toBeNull();
    expect(p(args({ resume: undefined }))).toEqual(args());
  });

  test("new session argv uses --session-id and inserts the launch row", () => {
    const { reg, pending, inserted } = setup(fakeCommand(["claude"], true, ["--x"]), ["a.json", "b.json"]);
    put(pending);
    const r = reg.resolve("claude", args(), { shell: [] });
    expect(r?.cmd).toEqual(["claude", "--session-id", SID, "--mcp-config", "a.json", "b.json", "--x"]);
    expect(r?.meta).toMatchObject({ agentSession: SID, account: ".claude" });
    expect(inserted).toEqual([{ id: LID, account: ".claude", claudeSessionId: SID, cwd: "C:\\proj", startedAt: 1234 }]);
  });

  test("resume argv", () => {
    const { reg, pending } = setup();
    put(pending);
    expect(reg.resolve("claude", args({ resume: true }), { shell: [] })?.cmd).toEqual(["claude", "--resume", SID]);
  });

  test("a launch that was not prepared is refused", () => {
    const { reg, inserted } = setup();
    expect(() => reg.resolve("claude", args(), { shell: [] })).toThrow();
    expect(inserted).toEqual([]);
  });

  test("unavailable command hides the launcher", () => {
    const { reg, pending } = setup(fakeCommand(["claude.exe"], false));
    put(pending);
    expect(reg.resolve("claude", args(), { shell: [] })).toBeNull();
  });

  test("cmd.exe guard texts", () => {
    const via = ["cmd.exe", "/c", "C:\\n\\claude.cmd"];
    const a = setup(fakeCommand(via), "C:\\a&b.json");
    put(a.pending);
    expect(() => a.reg.resolve("claude", args(), { shell: [] })).toThrow("The MCP config path contains characters that cannot be passed to a .cmd/.bat claude command.");
    const b = setup(fakeCommand(via, true, ["--p=%PATH%"]));
    put(b.pending);
    expect(() => b.reg.resolve("claude", args(), { shell: [] })).toThrow(
      'Claude arguments with " % ! ^ & | < > ( ) or line breaks cannot be passed to a .cmd/.bat claude command.',
    );
    expect(b.inserted).toEqual([]);
  });

  test("env scrub, config dir rule, token and launch id", () => {
    const { reg, pending } = setup();
    put(pending);
    const env = reg.resolve("claude", args(), { shell: [] })?.env;
    expect(env).toEqual({ PATH: "p", COLORTERM: "truecolor", KEDALION_MCP_TOKEN: "tok", KEDALION_SESSION_ID: LID });
    pending.put({ launchId: LID, account: ".claude-work", cwd: "C:\\proj", sessionId: SID });
    expect(reg.resolve("claude", args({ account: ".claude-work" }), { shell: [] })?.env.CLAUDE_CONFIG_DIR).toBe(WORK.dir);
  });
});

describe("claudeEnv", () => {
  test("scrubs case-insensitively and keeps unrelated variables", () => {
    const env = claudeEnv(WORK, { Path: "p", claudecode: "1", CLAUDE_PID: "2", CLAUDE_EFFORT: "x", Claude_Code_Entrypoint: "e", COLORTERM: "24bit", KEDALION_MCP_TOKEN: "old" }, { launchId: LID });
    expect(env).toEqual({ Path: "p", COLORTERM: "truecolor", CLAUDE_CONFIG_DIR: WORK.dir, KEDALION_SESSION_ID: LID });
  });
});

describe("launch preparer", () => {
  function prep(over: Partial<Parameters<typeof createLaunchPreparer>[0]> = {}) {
    const pending = createPendingLaunches();
    const ids = ["new-session", "launch-1"];
    const p = createLaunchPreparer({
      accounts: () => [DEFAULT],
      pending,
      command: fakeCommand(["claude"]),
      hasTranscript: () => false,
      sessionCwd: () => "C:\\sess",
      liveClaudeCount: () => 0,
      softCap: () => 12,
      isDir: (d) => d !== "C:\\gone",
      newId: () => ids.shift() as string,
      ...over,
    });
    return { p, pending };
  }

  test("new session: fresh ids, resume false, pending remembered", async () => {
    const { p, pending } = prep();
    const r = await p.prepare({ account: ".claude", dir: "C:\\proj" });
    expect(r).toEqual({
      ok: true,
      sessionId: "new-session",
      launchId: "launch-1",
      cwd: "C:\\proj",
      launcher: { kind: "claude", args: { account: ".claude", launchId: "launch-1", sessionId: "new-session", resume: false } },
    });
    expect(pending.take("launch-1")).toEqual({ launchId: "launch-1", account: ".claude", cwd: "C:\\proj", sessionId: "new-session" });
  });

  test("resume iff a transcript exists; cwd falls back to the session's", async () => {
    const yes = await prep({ hasTranscript: () => true }).p.prepare({ account: ".claude", sessionId: "abc" });
    expect(yes).toMatchObject({ ok: true, sessionId: "abc", cwd: "C:\\sess", launcher: { args: { resume: true } } });
    const no = await prep().p.prepare({ account: ".claude", sessionId: "abc" });
    expect(no).toMatchObject({ ok: true, launcher: { args: { resume: false } } });
  });

  test("errors", async () => {
    expect(await prep().p.prepare({ account: "zz" })).toEqual({ ok: false, error: "unknownAccount" });
    expect(await prep().p.prepare({ account: ".claude", dir: "C:\\gone" })).toEqual({ ok: false, error: "cwdMissing", cwd: "C:\\gone" });
    expect(await prep({ command: fakeCommand(["claude.exe"], false) }).p.prepare({ account: ".claude", dir: "C:\\proj" })).toEqual({ ok: false, error: "claudeNotFound" });
  });

  test("soft cap warns at the cap and never blocks", async () => {
    const r = await prep({ liveClaudeCount: () => 12 }).p.prepare({ account: ".claude", dir: "C:\\proj" });
    expect(r).toMatchObject({ ok: true, warn: { live: 12, cap: 12 } });
    expect(await prep({ liveClaudeCount: () => 11 }).p.prepare({ account: ".claude", dir: "C:\\proj" })).not.toHaveProperty("warn");
  });

  test("createClaudeCommand type is usable as the preparer command", async () => {
    const cmd = createClaudeCommand({ settings: () => ({ claudeCommand: "", claudeArgs: [] }), isApproved: () => false, platform: "linux" });
    const { p } = prep({ command: cmd });
    expect((await p.prepare({ account: ".claude", dir: "C:\\proj" })).ok).toBe(true);
  });
});
