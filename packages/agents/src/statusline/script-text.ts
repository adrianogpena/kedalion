/**
 * The statusLine wrapper Kedalion writes to `~/.kedalion/statusline/statusline.mjs` (argv[2] = installed account id).
 * Plain ESM with node builtins only, so it runs under node or bun. It never fails: every error is swallowed.
 * No backticks and no dollar-brace sequences below: the text sits in a String.raw template.
 */
export const STATUSLINE_SCRIPT_FILE = "statusline.mjs";

export const STATUSLINE_SCRIPT = String.raw`// Claude Code statusLine command installed by Kedalion (one per account, argv[2] = account id).
// Appends one usage record per call to spool/spool.jsonl, then prints the chained previous statusLine output.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHAIN_TIMEOUT_MS = 5000;
const LIVE_FRESH_MS = 200000;
const START = Date.now() - Math.round(process.uptime() * 1000);
let counter = 0;

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const round1 = (n) => Math.round(n * 10) / 10;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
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
  if (input.model !== undefined && input.model !== null) rec.model = input.model;
  const effort = effortOf(input);
  if (effort) rec.effort = effort;
  if (typeof input.version === 'string' && input.version) rec.version = input.version;
  const cw = input.context_window;
  if (isObj(cw)) {
    const ctx = { ...cw };
    if (isNum(cw.used_percentage)) ctx.used_percentage = round1(cw.used_percentage);
    rec.context_window = ctx;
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

function spool(dir, input, installed) {
  if (!isObj(input) || typeof input.session_id !== 'string' || !input.session_id) return;
  const folder = join(dir, 'spool');
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, 'spool.jsonl'), JSON.stringify(recordOf(input, installed)) + '\n');
}

function summaryOf(input) {
  if (!isObj(input)) return '';
  const cwd = typeof input.cwd === 'string' ? input.cwd : typeof input.workspace?.current_dir === 'string' ? input.workspace.current_dir : '';
  if (!cwd) return '';
  const p = input.context_window?.used_percentage;
  return isNum(p) ? cwd + ' · ctx ' + Math.round(p) + '%' : cwd;
}

/**
 * "5h N% · 7d N%" for the end of the line: the payload's own reading when it has one, else the live poll
 * (agents/usage/ACCOUNT/_live.json next to the statusline folder), marked (stale) when older than 200 s.
 */
function limitsOf(dir, installed, input) {
  if (!isObj(input)) return '';
  let rl = input.rate_limits;
  let stale = false;
  if (!isObj(rl) || (!isObj(rl.five_hour) && !isObj(rl.seven_day))) {
    const id = accountOf(installed).id.replace(/[^A-Za-z0-9._-]/g, '_');
    const live = readJson(join(dir, '..', 'agents', 'usage', id, '_live.json'));
    rl = live.rate_limits;
    stale = !(isNum(live.updatedAt) && Date.now() - live.updatedAt < LIVE_FRESH_MS);
  }
  if (!isObj(rl)) return '';
  const parts = [];
  for (const [k, label] of [['five_hour', '5h'], ['seven_day', '7d']]) {
    const p = isObj(rl[k]) ? rl[k].used_percentage : undefined;
    if (isNum(p)) parts.push(label + ' ' + Math.round(p) + '%');
  }
  return parts.length ? parts.join(' · ') + (stale ? ' (stale)' : '') : '';
}

function previousCommand(dir, installed) {
  try {
    const prev = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))?.[installed]?.previous;
    return prev && typeof prev.command === 'string' && prev.command ? prev.command : undefined;
  } catch {
    return undefined;
  }
}

function main() {
  const installed = process.argv[2] ?? '';
  const dir = dirname(fileURLToPath(import.meta.url));
  const raw = readStdin();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    input = undefined;
  }
  try {
    spool(dir, input, installed);
  } catch {
    // never block Claude: an unwritable spool only skips the record
  }
  const command = previousCommand(dir, installed);
  let out = '';
  if (command) {
    const res = spawnSync(command, { input: raw, shell: true, encoding: 'utf8', timeout: CHAIN_TIMEOUT_MS, windowsHide: true });
    out = res.stdout || '';
  } else {
    out = summaryOf(input);
  }
  let limits = '';
  try {
    limits = limitsOf(dir, installed, input);
  } catch {
    // the limits suffix is optional
  }
  if (limits) out = out.replace(/\s+$/, '') + (out.trim() ? ' · ' : '') + limits;
  if (out) process.stdout.write(out);
}

try {
  main();
} catch {
  // the status line must never fail
}
`;
