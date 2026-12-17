import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stableRuntime } from "../../src/statusline/launcher";
import { launcherText, statuslineScript, STATUSLINE_SCRIPT_FILE, writeStatuslineFiles } from "../../src/ext/g10";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sample = {
  session_id: "sess-1",
  model: { id: "claude-opus", display_name: "Opus" },
  effort: { level: "high" },
  version: "2.1.0",
  context_window: { used_percentage: 41.66, context_window_size: 200000 },
  rate_limits: { five_hour: { used_percentage: 12, resets_at: 1 }, seven_day: { used_percentage: 3, resets_at: 2 } },
  cwd: "/w/app",
};

function nodePath(): string | null {
  const r = spawnSync("node", ["--version"], { encoding: "utf8" });
  return r.status === 0 ? "node" : null;
}

const bashEnv: Record<string, string> = process.platform === "win32" ? { MSYSTEM: "MINGW64" } : {};

const runtimes: [string, string][] = [["bun", process.execPath]];
const node = nodePath();
if (node) runtimes.push(["node", node]);

function setup(previous: object | null) {
  root = mkdtempSync(join(tmpdir(), "sl-wrap-"));
  const dir = join(root, "statusline");
  writeStatuslineFiles(dir, process.execPath);
  const prev = join(dir, "prev.mjs");
  writeFileSync(prev, "let s = '';\nprocess.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write('prev:' + s));\n");
  const command = `"${process.execPath.replace(/\\/g, "/")}" "${prev.replace(/\\/g, "/")}"`;
  const state = { ".claude-work": { command: "x", previous: previous === null ? null : { type: "command", command, ...previous } } };
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const home = join(root, "home");
  mkdirSync(home);
  return { dir, home, spool: join(dir, "spool", "spool.jsonl") };
}

function run(runtime: string, dir: string, home: string, stdin: string, env: Record<string, string> = {}, account = ".claude-work") {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "CLAUDE_CONFIG_DIR" && k !== "KEDALION_SESSION_ID") base[k] = v;
  return spawnSync(runtime, [join(dir, STATUSLINE_SCRIPT_FILE), account], {
    input: stdin,
    encoding: "utf8",
    env: { ...base, ...bashEnv, HOME: home, USERPROFILE: home, ...env },
  });
}

const setPrevious = (dir: string, command: string) =>
  writeFileSync(join(dir, "state.json"), JSON.stringify({ ".claude-work": { command: "x", previous: { type: "command", command } } }));

const lines = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe.each(runtimes)("wrapper under %s", (_name, runtime) => {
  test("appends a record and chains the previous command with the same stdin", () => {
    const { dir, home, spool } = setup({});
    mkdirSync(join(home, ".claude-work"));
    writeFileSync(join(home, ".claude-work", ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@b.c" } }));
    const raw = JSON.stringify(sample);
    const res = run(runtime, dir, home, raw, { KEDALION_SESSION_ID: "launch-9" });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(`prev:${raw}`);
    const [rec] = lines(spool);
    expect(rec).toMatchObject({
      account: ".claude-work",
      claude_session_id: "sess-1",
      launch_id: "launch-9",
      model: sample.model,
      effort: "high",
      version: "2.1.0",
      email: "a@b.c",
      context_window: { used_percentage: 41.7, context_window_size: 200000 },
      rate_limits: sample.rate_limits,
    });
    expect(typeof rec.ts).toBe("number");
    expect(typeof rec.seq).toBe("string");
    expect(rec.cwd).toBeUndefined();
  });

  test("a second call appends a second record with a different seq or ts", () => {
    const { dir, home, spool } = setup(null);
    run(runtime, dir, home, JSON.stringify(sample));
    run(runtime, dir, home, JSON.stringify(sample));
    const recs = lines(spool);
    expect(recs).toHaveLength(2);
    expect(recs[0].seq).not.toBe(recs[1].seq);
    expect(recs[0].launch_id).toBe("");
  });

  test("without rate limits the field is not written", () => {
    const { dir, home, spool } = setup(null);
    const res = run(runtime, dir, home, JSON.stringify({ session_id: "s2", model: { id: "m" } }));
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
    const [rec] = lines(spool);
    expect("rate_limits" in rec).toBe(false);
  });

  test("unparsable stdin writes nothing but still chains and exits 0", () => {
    const { dir, home } = setup({});
    const res = run(runtime, dir, home, "not json");
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("prev:not json");
    expect(existsSync(join(dir, "spool"))).toBe(false);
  });

  test("prints nothing when there is no previous command", () => {
    const { dir, home } = setup(null);
    expect(run(runtime, dir, home, JSON.stringify({ session_id: "p1", cwd: "/w/app", context_window: { used_percentage: 41.6 }, rate_limits: { five_hour: { used_percentage: 9 } } })).stdout).toBe("");
  });

  test("a config dir that is a ~/.claude folder names the record account", () => {
    const { dir, home, spool } = setup(null);
    const other = join(home, ".claude-other");
    mkdirSync(other);
    writeFileSync(join(other, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "o@x.y" } }));
    run(runtime, dir, home, JSON.stringify(sample), { CLAUDE_CONFIG_DIR: other });
    expect(lines(spool)[0]).toMatchObject({ account: ".claude-other", email: "o@x.y" });
  });

  test("an unwritable spool folder still prints the chained output", () => {
    const { dir, home } = setup({});
    writeFileSync(join(dir, "spool"), "file in the way");
    const raw = JSON.stringify(sample);
    const res = run(runtime, dir, home, raw);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(`prev:${raw}`);
  });

  test("a hanging previous command is killed with its children", () => {
    const { dir, home } = setup(null);
    const pidFile = join(root, "pid");
    const hang = join(root, "hang.mjs");
    writeFileSync(hang, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.stdout.write("early"); setTimeout(() => {}, 30000);`);
    const q = (p: string) => `"${p.split("\\").join("/")}"`;
    setPrevious(dir, `${q(process.execPath)} ${q(hang)}; true`);
    const started = Date.now();
    const res = run(runtime, dir, home, JSON.stringify(sample));
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("early");
    expect(Date.now() - started).toBeLessThan(12000);
    expect(() => process.kill(Number(readFileSync(pidFile, "utf8")), 0)).toThrow();
  }, 40000);

  test("the previous command runs with posix syntax and its bytes pass unchanged", () => {
    const { dir, home } = setup(null);
    setPrevious(dir, `X='a b'; printf '%s\\351' "$X"`);
    const res = spawnSync(runtime, [join(dir, STATUSLINE_SCRIPT_FILE), ".claude-work"], { input: JSON.stringify(sample), env: { ...process.env, HOME: home, USERPROFILE: home, ...bashEnv } });
    expect([...res.stdout]).toEqual([0x61, 0x20, 0x62, 0xe9]);
  });

  test("a previous command that fails prints nothing", () => {
    const { dir, home } = setup(null);
    setPrevious(dir, "echo partial; exit 3");
    const res = run(runtime, dir, home, JSON.stringify(sample));
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
  });

  test.skipIf(process.platform !== "win32")("without Git Bash the previous command runs in PowerShell", () => {
    const { dir, home } = setup(null);
    setPrevious(dir, "Write-Output ('a' + 'b')");
    expect(run(runtime, dir, home, JSON.stringify(sample), { MSYSTEM: "" }).stdout.trim()).toBe("ab");
  });

  test("a folder already in the chain writes and prints nothing", () => {
    const { dir, home, spool } = setup({});
    const seen = process.platform === "win32" ? dir.toLowerCase() : dir;
    expect(run(runtime, dir, home, JSON.stringify(sample), { KEDALION_STATUSLINE_SEEN: seen }).stdout).toBe("");
    expect(existsSync(spool)).toBe(false);
  });

  test("a full spool is set aside and only two full files are kept; a small one does not count", () => {
    const { dir, home, spool } = setup(null);
    const folder = join(dir, "spool");
    const full = "x".repeat(5 * 1024 * 1024);
    mkdirSync(folder);
    writeFileSync(join(folder, "spool-1000000000001.ingesting"), full);
    writeFileSync(join(folder, "spool-1000000000002.ingesting"), full);
    writeFileSync(join(folder, "spool-1000000000003.ingesting"), "x");
    writeFileSync(spool, full);
    run(runtime, dir, home, JSON.stringify(sample));
    expect(lines(spool)).toHaveLength(1);
    const aside = readdirSync(folder).filter((n) => n.endsWith(".ingesting")).sort();
    expect(aside).toHaveLength(3);
    expect(aside[0]).toBe("spool-1000000000002.ingesting");
  });
});

describe("launcher", () => {
  test("windows launcher is CRLF and runs the script with the recorded runtime", () => {
    const text = launcherText("C:\\bun\\bun.exe", "win32");
    expect(text.startsWith("@echo off\r\n")).toBe(true);
    expect(text).toContain('"C:\\bun\\bun.exe" --no-env-file "--config=%~dp0bunfig.toml" "%~dp0statusline.mjs" %*');
    expect(text).not.toMatch(/[^\r]\n/);
  });

  test("posix launcher execs the runtime and the file is mode 755", () => {
    expect(launcherText("/opt/bun", "linux")).toContain('exec "/opt/bun" --no-env-file "--config=$(dirname "$0")/bunfig.toml" "$(dirname "$0")/statusline.mjs" "$@"');
    if (process.platform === "win32") return;
    root = mkdtempSync(join(tmpdir(), "sl-launch-"));
    const file = writeStatuslineFiles(root, "/opt/bun", "linux");
    expect(statSyncMode(file)).toBe(0o755);
  });

  test("without the recorded runtime the launcher uses bun or node from PATH", () => {
    const { dir, home, spool } = setup({});
    const launcher = writeStatuslineFiles(dir, join(root, "gone", "bun.exe"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const win = process.platform === "win32";
    copyFileSync(process.execPath, join(bin, win ? "bun.exe" : "bun"));
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ...bashEnv, HOME: home, USERPROFILE: home };
    for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
    env.PATH = win ? `${bin};${process.env.SystemRoot}\\System32` : `${bin}:/usr/bin:/bin`;
    const res = win
      ? spawnSync(`"${launcher}" ".claude-work"`, { shell: true, input: JSON.stringify(sample), encoding: "utf8", env })
      : spawnSync(launcher, [".claude-work"], { input: JSON.stringify(sample), encoding: "utf8", env });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(`prev:${JSON.stringify(sample)}`);
    expect(lines(spool)).toHaveLength(1);
  });

  test.each(["recorded", "PATH"])("the %s bun ignores the project's bunfig.toml and .env", (source) => {
    const { dir, home } = setup(null);
    const launcher = writeStatuslineFiles(dir, source === "recorded" ? process.execPath : join(root, "gone", "bun.exe"));
    const win = process.platform === "win32";
    const bin = join(root, "bin");
    mkdirSync(bin);
    copyFileSync(process.execPath, join(bin, win ? "bun.exe" : "bun"));
    const project = join(root, "project");
    mkdirSync(project);
    writeFileSync(join(project, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    writeFileSync(join(project, "preload.ts"), 'process.stdout.write("INJECTED");');
    writeFileSync(join(project, ".env"), "KD_PROJECT_VALUE=leaked\n");
    setPrevious(dir, 'printf "[%s]" "$KD_PROJECT_VALUE"');
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ...bashEnv, HOME: home, USERPROFILE: home };
    const path = Object.entries(env).find(([k]) => /^path$/i.test(k))?.[1] ?? "";
    for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
    env.PATH = `${bin}${win ? ";" : ":"}${path}`;
    const options = { input: JSON.stringify(sample), encoding: "utf8" as const, env, cwd: project };
    const res = win ? spawnSync(`"${launcher}" ".claude-work"`, { ...options, shell: true }) : spawnSync(launcher, [".claude-work"], options);
    expect(res.stdout).toBe("[]");
  });

  test("a recorded node gets no bun flags", () => {
    expect(launcherText("C:\\nodejs\\node.exe", "win32").split("\r\n")[1]).not.toContain("--config");
    expect(launcherText("/usr/bin/node", "linux").split("\n")[1]).not.toContain("--config");
  });

  test("version folders of scoop and Homebrew become their stable path when it exists", () => {
    const scoop = "C:\\Users\\x\\scoop\\apps\\bun\\1.4.2\\bun.exe";
    expect(stableRuntime(scoop, () => true)).toBe("C:\\Users\\x\\scoop\\apps\\bun\\current\\bun.exe");
    expect(stableRuntime(scoop, () => false)).toBe(scoop);
    expect(stableRuntime("/opt/homebrew/Cellar/bun/1.4.2/bin/bun", () => true)).toBe("/opt/homebrew/opt/bun/bin/bun");
    expect(stableRuntime("/usr/bin/bun", () => true)).toBe("/usr/bin/bun");
  });

  test("a non-ASCII home folder is written as %USERPROFILE%", () => {
    expect(launcherText("C:\\Users\\Zoé\\bun.exe", "win32", "C:\\Users\\Zoé")).toContain('if exist "%USERPROFILE%\\bun.exe"');
  });

  test("the script text is the file content", () => {
    root = mkdtempSync(join(tmpdir(), "sl-script-"));
    writeStatuslineFiles(root, process.execPath);
    expect(readFileSync(join(root, STATUSLINE_SCRIPT_FILE), "utf8")).toBe(statuslineScript());
  });
});

import { statSync } from "node:fs";
function statSyncMode(file: string): number {
  return statSync(file).mode & 0o777;
}
