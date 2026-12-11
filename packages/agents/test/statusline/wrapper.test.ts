import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    env: { ...base, HOME: home, USERPROFILE: home, ...env },
  });
}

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
    expect(res.stdout).toBe(`prev:${raw} · 5h 12% · 7d 3%`);
    const [rec] = lines(spool);
    expect(rec).toMatchObject({
      account: ".claude-work",
      claude_session_id: "sess-1",
      launch_id: "launch-9",
      model: sample.model,
      effort: "high",
      version: "2.1.0",
      email: "a@b.c",
      context_window: { used_percentage: 41.7 },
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

  test("prints the cwd and context when there is no previous command", () => {
    const { dir, home } = setup(null);
    expect(run(runtime, dir, home, JSON.stringify({ session_id: "p1", cwd: "/w/app", context_window: { used_percentage: 41.6 } })).stdout).toBe("/w/app \u00b7 ctx 42%");
    expect(run(runtime, dir, home, JSON.stringify({ session_id: "p2", cwd: "/w/app" })).stdout).toBe("/w/app");
    expect(run(runtime, dir, home, JSON.stringify({ session_id: "p3" })).stdout).toBe("");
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
    expect(res.stdout).toBe(`prev:${raw} · 5h 12% · 7d 3%`);
  });

  test("appends the limits: the payload first, else the live poll, marked stale when old", () => {
    const { dir, home, root: base } = setup2();
    const live = (age: number) => {
      const folder = join(base, "agents", "usage", ".claude-work");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "_live.json"), JSON.stringify({ updatedAt: Date.now() - age, rate_limits: { five_hour: { used_percentage: 88.4 }, seven_day: { used_percentage: 41 } } }));
    };
    const out = (payload: object) => run(runtime, dir, home, JSON.stringify(payload)).stdout;
    expect(out({ session_id: "l1", cwd: "/w", rate_limits: { five_hour: { used_percentage: 9 } } })).toBe("/w · 5h 9%");
    expect(out({ session_id: "l0", cwd: "/w" })).toBe("/w");
    live(5_000);
    expect(out({ session_id: "l2", cwd: "/w" })).toBe("/w · 5h 88% · 7d 41%");
    live(600_000);
    expect(out({ session_id: "l3", cwd: "/w" })).toBe("/w · 5h 88% · 7d 41% (stale)");
  });
});

function setup2() {
  const r = setup(null);
  return { ...r, root };
}

describe("launcher", () => {
  test("windows launcher is CRLF and runs the script with the recorded runtime", () => {
    const text = launcherText("C:\\bun\\bun.exe", "win32");
    expect(text.startsWith("@echo off\r\n")).toBe(true);
    expect(text).toContain('"C:\\bun\\bun.exe" "%~dp0statusline.mjs" %*');
    expect(text).not.toMatch(/[^\r]\n/);
  });

  test("posix launcher execs the runtime and the file is mode 755", () => {
    expect(launcherText("/opt/bun", "linux")).toContain('exec "/opt/bun" "$(dirname "$0")/statusline.mjs" "$@"');
    if (process.platform === "win32") return;
    root = mkdtempSync(join(tmpdir(), "sl-launch-"));
    const file = writeStatuslineFiles(root, "/opt/bun", "linux");
    expect(statSyncMode(file)).toBe(0o755);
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
