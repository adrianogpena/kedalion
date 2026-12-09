// Part 3: Job Object kill-on-close. Run: bun job.ts
// Parent starts job-child.ts, kills only the harness (no /T), then checks with tasklist that the cmd -> ping tree is gone.
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dir, '.tmp');
mkdirSync(dir, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function tasks(): string {
  return Bun.spawnSync(['tasklist', '/FO', 'CSV', '/NH']).stdout.toString();
}
const alive = (pid: number, list: string) => list.split('\n').some((l) => l.startsWith(`"`) && l.split('","')[1] === String(pid));

async function once(mode: 'job' | 'nojob') {
  const pidfile = join(dir, `pids-${mode}.json`);
  rmSync(pidfile, { force: true });
  const h = Bun.spawn([process.execPath, join(import.meta.dir, 'job-child.ts'), mode, pidfile], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  for (let i = 0; i < 50 && !existsSync(pidfile); i++) await sleep(100);
  if (!existsSync(pidfile)) return { mode, error: 'child did not start' };
  await sleep(500);
  const pids = JSON.parse(readFileSync(pidfile, 'utf8')) as { harness: number; cmd: number };
  // the ping.exe grandchild is a child of cmd: find it via wmic-free CIM query
  const ps = Bun.spawnSync(['powershell', '-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pids.cmd}").ProcessId`]).stdout.toString().trim();
  const ping = ps ? Number(ps.split(/\s+/)[0]) : null;
  const before = tasks();
  const beforeAlive = { harness: alive(pids.harness, before), cmd: alive(pids.cmd, before), ping: ping ? alive(ping, before) : null };
  Bun.spawnSync(['taskkill', '/F', '/PID', String(pids.harness)]); // harness only, no /T
  await h.exited;
  await sleep(1500);
  const after = tasks();
  const afterAlive = { harness: alive(pids.harness, after), cmd: alive(pids.cmd, after), ping: ping ? alive(ping, after) : null };
  Bun.spawnSync(['taskkill', '/F', '/T', '/PID', String(pids.cmd)]); // cleanup
  if (ping) Bun.spawnSync(['taskkill', '/F', '/PID', String(ping)]);
  return { mode, pids: { ...pids, ping }, beforeAlive, afterAlive };
}

export async function runJob() {
  const withJob = await once('job');
  const control = await once('nojob');
  const j = withJob as any;
  const c = control as any;
  const pass = !!j.afterAlive && !j.afterAlive.cmd && !j.afterAlive.ping && !!c.afterAlive && (c.afterAlive.cmd === true || c.afterAlive.ping === true);
  return { pass, withJob, control, treeKilledWithJob: j.afterAlive ? !j.afterAlive.cmd && !j.afterAlive.ping : null, controlLeftsTree: c.afterAlive ? !!(c.afterAlive.cmd || c.afterAlive.ping) : null };
}

if (import.meta.main) console.log(JSON.stringify(await runJob(), null, 1));
