/**
 * The statusLine wrapper Kedalion writes to `~/.kedalion/statusline/statusline.mjs` (argv[2] = installed account id).
 * Plain ESM with node builtins only, so it runs under node or bun. It never fails: every error is swallowed.
 * No backticks and no dollar-brace sequences below: the text sits in a String.raw template.
 */
export const STATUSLINE_SCRIPT_FILE = "statusline.mjs";

export const STATUSLINE_SCRIPT = String.raw`// Claude Code statusLine command installed by Kedalion (one per account, argv[2] = account id).
// Appends one usage record per call to spool/spool.jsonl, then prints only the chained previous statusLine output (nothing without one).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHAIN_TIMEOUT_MS = 5000;
/** Wait for the last output after the previous command's shell has exited; a background job may keep the pipe open. */
const DRAIN_MS = 250;
const SPOOL_MAX_BYTES = 5 * 1024 * 1024;
const SPOOL_KEEP = 2;
/** Statusline folders already running in this chain: a folder met twice ends it. */
const SEEN_ENV = 'KEDALION_STATUSLINE_SEEN';
const WIN = process.platform === 'win32';
const START = Date.now() - Math.round(process.uptime() * 1000);
let counter = 0;

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const round1 = (n) => Math.round(n * 10) / 10;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const norm = (p) => (WIN ? p.toLowerCase() : p);

function readStdin() {
  try {
    return readFileSync(0);
  } catch {
    return Buffer.alloc(0);
  }
}

function readJson(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

/** The record's account: env CLAUDE_CONFIG_DIR when it is a ~/.claude* folder, else the installed id (argv[2]). */
function accountOf(installed) {
  const env = process.env.CLAUDE_CONFIG_DIR;
  if (env) {
    const abs = resolve(env);
    const name = basename(abs);
    if (/^\.claude[A-Za-z0-9._-]*$/.test(name) && norm(dirname(abs)) === norm(resolve(homedir()))) return { id: name, dir: abs };
  }
  return { id: installed, dir: join(homedir(), installed) };
}

function emailOf(account) {
  const files = [join(account.dir, '.claude.json')];
  if (account.id === '.claude') files.push(join(homedir(), '.claude.json'));
  for (const file of files) {
    const e = readJson(file).oauthAccount?.emailAddress;
    if (typeof e === 'string' && e) return e;
  }
  return undefined;
}

function effortOf(input) {
  const e = input.effort;
  if (typeof e === 'string' && e) return e;
  if (isObj(e) && typeof e.level === 'string' && e.level) return e.level;
  return undefined;
}

function recordOf(input, installed) {
  const account = accountOf(installed);
  const rec = {
    account: account.id,
    claude_session_id: input.session_id,
    launch_id: process.env.KEDALION_SESSION_ID || '',
    ts: Date.now(),
    seq: process.pid + '-' + START + '-' + ++counter,
  };
  if (typeof input.model === 'string') rec.model = input.model;
  else if (isObj(input.model)) rec.model = { id: input.model.id, display_name: input.model.display_name };
  const effort = effortOf(input);
  if (effort) rec.effort = effort;
  if (typeof input.version === 'string' && input.version) rec.version = input.version;
  const cw = input.context_window;
  if (isObj(cw)) {
    const ctx = {};
    if (isNum(cw.used_percentage)) ctx.used_percentage = round1(cw.used_percentage);
    if (isNum(cw.context_window_size)) ctx.context_window_size = cw.context_window_size;
    if (Object.keys(ctx).length > 0) rec.context_window = ctx;
  }
  const rl = input.rate_limits;
  if (isObj(rl)) {
    const limits = {};
    for (const k of ['five_hour', 'seven_day']) {
      const w = rl[k];
      if (isObj(w)) limits[k] = { used_percentage: w.used_percentage, resets_at: w.resets_at };
    }
    if (Object.keys(limits).length > 0) rec.rate_limits = limits;
  }
  const email = emailOf(account);
  if (email) rec.email = email;
  return rec;
}

/** Sets a full spool aside under a name the ingest also reads, keeping the newest of those files up to the size of SPOOL_KEEP full ones. */
function rotate(folder, file) {
  try {
    if (statSync(file).size < SPOOL_MAX_BYTES) return;
    renameSync(file, join(folder, 'spool-' + Date.now() + '-' + process.pid + '.ingesting'));
    const old = readdirSync(folder).filter((n) => /^spool-\d+.*\.ingesting$/.test(n)).sort();
    // by size, not count: two sessions rotating at once can set a nearly empty file aside
    let room = (SPOOL_KEEP + 0.5) * SPOOL_MAX_BYTES;
    for (const n of old.reverse()) {
      room -= statSync(join(folder, n)).size;
      if (room < 0) unlinkSync(join(folder, n));
    }
  } catch {
    // no spool yet, or another process holds a file: next call
  }
}

function spool(dir, input, installed) {
  if (!isObj(input) || typeof input.session_id !== 'string' || !input.session_id) return;
  const folder = join(dir, 'spool');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'spool.jsonl');
  rotate(folder, file);
  appendFileSync(file, JSON.stringify(recordOf(input, installed)) + '\n', { mode: 0o600 });
}

function previousCommand(dir, installed) {
  try {
    const prev = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))?.[installed]?.previous;
    return prev && typeof prev.command === 'string' && prev.command ? prev.command : undefined;
  } catch {
    return undefined;
  }
}

/** Git Bash when Claude Code runs statusLine commands with it (it sets MSYSTEM), else undefined. */
function gitBash() {
  if (!WIN || !process.env.MSYSTEM) return undefined;
  const set = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (set && existsSync(set)) return set;
  for (const d of (process.env.PATH || '').split(delimiter)) {
    // these two hold the WSL launcher, not Git Bash
    if (!d || /\\(system32|windowsapps)\\?$/i.test(d)) continue;
    const file = join(d, 'bash.exe');
    if (existsSync(file)) return file;
  }
  return undefined;
}

/** Kills the process and everything it started. No process group on POSIX: that would cost the command its terminal. */
function killTree(pid) {
  if (!pid) return;
  const quiet = { encoding: 'utf8', timeout: 2000, windowsHide: true };
  if (WIN) {
    spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], quiet);
    return;
  }
  const rows = (spawnSync('ps', ['-A', '-o', 'pid=,ppid='], quiet).stdout || '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const pids = [pid];
  for (let i = 0; i < pids.length; i++) for (const [child, parent] of rows) if (parent === pids[i] && !pids.includes(child)) pids.push(child);
  for (const p of pids) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // gone already
    }
  }
}

/** Starts the command in the shell Claude Code would use: Git Bash, or PowerShell on Windows without it. */
function start(command, options) {
  const bash = gitBash();
  if (bash) return spawn(bash, ['-c', command], options);
  if (WIN && !process.env.MSYSTEM) {
    const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return spawn(shell, ['-NoProfile', '-Command', command], options);
  }
  return spawn(command, { ...options, shell: true });
}

/** Runs the previous command with the same stdin; resolves with its stdout bytes, or none when it failed (Claude Code shows nothing then). */
function chain(command, raw, seen) {
  return new Promise((done) => {
    const chunks = [];
    let stopped = false;
    const finish = () => done(stopped || child.exitCode === 0 ? Buffer.concat(chunks) : Buffer.alloc(0));
    const options = { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, [SEEN_ENV]: seen } };
    const child = start(command, options);
    child.on('error', finish);
    child.on('close', finish);
    child.on('exit', () => setTimeout(finish, DRAIN_MS));
    child.stdout.on('data', (d) => chunks.push(d));
    child.stdin.on('error', () => {});
    child.stdin.end(raw);
    const stop = () => {
      stopped = child.exitCode === null;
      if (child.exitCode === null && child.signalCode === null) killTree(child.pid);
      finish();
    };
    setTimeout(stop, CHAIN_TIMEOUT_MS);
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, stop);
  });
}

async function main() {
  const installed = process.argv[2] ?? '';
  const dir = dirname(fileURLToPath(import.meta.url));
  const seen = (process.env[SEEN_ENV] || '').split(delimiter).filter(Boolean);
  if (seen.includes(norm(dir))) return;
  const raw = readStdin();
  let input;
  try {
    input = JSON.parse(raw.toString('utf8'));
  } catch {
    input = undefined;
  }
  try {
    spool(dir, input, installed);
  } catch {
    // never block Claude: an unwritable spool only skips the record
  }
  const command = previousCommand(dir, installed);
  if (!command) return;
  const out = await chain(command, raw, [...seen, norm(dir)].join(delimiter));
  if (out.length) await new Promise((done) => process.stdout.write(out, done));
}

process.stdout.on('error', () => process.exit(0));
try {
  await main();
} catch {
  // the status line must never fail
}
process.exit(0);
`;
