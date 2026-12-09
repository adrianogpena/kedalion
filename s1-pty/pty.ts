// Part 1: 10 concurrent ConPTY sessions (cmd /c script, resize, write, exit /b n) + one interactive claude session.
// Run: bun pty.ts   (prints JSON; run.ts composes it)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dir, '.tmp');
mkdirSync(dir, { recursive: true });

function spawnPty(cmd: string[], cols: number, rows: number) {
  const chunks: string[] = [];
  const dec = new TextDecoder();
  const proc = Bun.spawn(cmd, {
    env: { ...process.env, TERM: 'xterm-256color' },
    windowsHide: true,
    terminal: { cols, rows, data: (_t, d) => void chunks.push(dec.decode(d)) },
  });
  return { proc, out: () => chunks.join('') };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');

async function cmdSession(i: number) {
  const script = join(dir, `s${i}.cmd`);
  writeFileSync(script, ['@echo off', 'set /p L=', 'mode con', 'echo ECHO:%L%', `exit /b ${i}`, ''].join('\r\n'));
  const { proc, out } = spawnPty(['cmd.exe', '/c', script], 80, 24);
  await sleep(600);
  const cols = 100 + i;
  const rows = 30 + i;
  proc.terminal!.resize(cols, rows);
  await sleep(200);
  proc.terminal!.write(`hello-${i}\r\n`);
  const t0 = performance.now();
  const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 15000));
  const code = await Promise.race([proc.exited, timeout]);
  if (code === 'timeout') proc.kill();
  await sleep(200);
  const text = strip(out());
  const m = /Lines:\s+(\d+)/i.exec(text);
  const c = /Columns:\s+(\d+)/i.exec(text);
  const gotRows = m ? Number(m[1]) : null;
  const gotCols = c ? Number(c[1]) : null;
  const echo = text.includes(`ECHO:hello-${i}`);
  const r = {
    session: i,
    expectedExit: i,
    exit: code,
    exitOk: code === i,
    expectedSize: `${cols}x${rows}`,
    size: `${gotCols}x${gotRows}`,
    sizeOk: gotCols === cols && gotRows === rows,
    echoOk: echo,
    ms: Math.round(performance.now() - t0),
  };
  try { proc.terminal?.close(); } catch {}
  return r;
}

async function claudeSession() {
  const path = Bun.which('claude');
  if (!path) return { ran: false, reason: 'claude not on PATH' };
  const { proc, out } = spawnPty(['cmd.exe', '/c', 'claude'], 100, 30);
  await sleep(4000);
  const before = out().length;
  proc.terminal!.resize(120, 40);
  await sleep(1500);
  proc.terminal!.resize(90, 25);
  await sleep(1500);
  const alive = proc.exitCode === null;
  const bytes = out().length;
  const t0 = performance.now();
  Bun.spawnSync(['taskkill', '/F', '/T', '/PID', String(proc.pid)]);
  try { proc.terminal?.close(); } catch {}
  const code = await Promise.race([proc.exited, sleep(10000).then(() => 'timeout' as const)]);
  return { ran: true, path, aliveAfterResizes: alive, outputBeforeResize: before, outputTotal: bytes, killedExit: code, killMs: Math.round(performance.now() - t0), killOk: code !== 'timeout' };
}

export async function runPty() {
  const sessions = await Promise.all(Array.from({ length: 10 }, (_, i) => cmdSession(i)));
  const claude = await claudeSession();
  const pass = sessions.every((s) => s.exitOk && s.sizeOk && s.echoOk);
  return { pass, sessions, claude };
}

if (import.meta.main) console.log(JSON.stringify(await runPty(), null, 1));
