import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnPty } from "../src/pty";

const win = process.platform === "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
const env = () => ({ ...process.env } as Record<string, string>);
const CRLF = String.fromCharCode(13, 10);

function exitOf(p: ReturnType<typeof spawnPty>): Promise<number | null> {
  return new Promise((resolve) => p.onExit(resolve));
}

test.skipIf(!win)("pty echoes input, resizes and reports the exit code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kd-pty-"));
  const script = join(dir, "s.cmd");
  writeFileSync(script, ["@echo off", "set /p L=", "mode con", "echo ECHO:%L%", "exit /b 7", ""].join(CRLF));
  const p = spawnPty(["cmd.exe", "/c", script], { env: env(), cols: 80, rows: 24 });
  let out = "";
  p.onData((d) => (out += d));
  const exit = exitOf(p);
  await sleep(600);
  p.resize(101, 31);
  await sleep(200);
  p.write("hello" + CRLF);
  expect(await exit).toBe(7);
  await sleep(200);
  const text = strip(out);
  expect(text).toContain("ECHO:hello");
  expect(text).toMatch(/Columns:\s+101/);
  expect(text).toMatch(/Lines:\s+31/);
});

test.skipIf(!win)("output before the first subscriber is queued; late onExit replays the code", async () => {
  const p = spawnPty(["cmd.exe", "/c", "echo QUEUED & exit /b 3"], { env: env(), cols: 80, rows: 24 });
  await sleep(1500);
  let out = "";
  p.onData((d) => (out += d));
  expect(strip(out)).toContain("QUEUED");
  let code: number | null | undefined;
  p.onExit((c) => (code = c));
  expect(code).toBe(3);
  p.write("ignored");
  p.resize(10, 10);
  p.kill();
});

test.skipIf(!win)("kill ends a running session and TERM defaults are set", async () => {
  const p = spawnPty(["cmd.exe", "/c", "echo TERM=%TERM% COLORTERM=%COLORTERM% & ping -t 127.0.0.1 > nul"], { env: env(), cols: 80, rows: 24 });
  let out = "";
  p.onData((d) => (out += d));
  const exit = exitOf(p);
  await sleep(1000);
  expect(strip(out)).toContain("TERM=xterm-256color COLORTERM=truecolor");
  p.kill();
  const code = await Promise.race([exit, sleep(8000).then(() => "timeout" as const)]);
  expect(code).not.toBe("timeout");
});
