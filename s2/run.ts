// Runs every S2 measurement once and writes result.json. Exit 0 = everything was measured (pass or fail).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = import.meta.dir;
const root = join(tmpdir(), `kedalion-s2-${process.pid}`);
mkdirSync(root, { recursive: true });
const result: Record<string, any> = { platform: process.platform, arch: process.arch, bun: Bun.version, at: new Date().toISOString() };
const save = () => writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

function ps() {
  const out = Bun.spawnSync(['ps', '-axww', '-o', 'pid=,ppid=,pgid=,stat=,args=']).stdout.toString();
  return out.split('\n').flatMap((l) => {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    return m && !m[4]!.startsWith('Z') ? [{ pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, args: m[5]! }] : [];
  });
}

function windowsOf(pid: number) {
  if (process.platform !== 'darwin') return null;
  const jxa = `ObjC.import('CoreGraphics');
const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0,0)));
JSON.stringify(l.filter(w=>w.kCGWindowOwnerPID===${pid}).map(w=>({layer:w.kCGWindowLayer,onscreen:!!w.kCGWindowIsOnscreen,bounds:w.kCGWindowBounds})))`;
  const r = Bun.spawnSync(['osascript', '-l', 'JavaScript', '-e', jxa], { timeout: 20_000 });
  try {
    return JSON.parse(r.stdout.toString());
  } catch {
    return { error: r.stderr.toString().trim() };
  }
}

async function startApp(name: string, flags: string[]) {
  const home = join(root, name);
  mkdirSync(home);
  const proc = Bun.spawn([process.execPath, join(dir, 'main.ts'), '--home', home, ...flags], { stdout: 'ignore', stderr: Bun.file(join(home, 'stderr.txt')), detached: true });
  for (const end = Date.now() + 20_000; !existsSync(join(home, 'port')) && Date.now() < end; ) await Bun.sleep(50);
  const base = `http://127.0.0.1:${read(join(home, 'port'))}`;
  const get = (path: string, ms = 60_000): Promise<any> =>
    fetch(`${base}/${path}`, { signal: AbortSignal.timeout(ms) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
  return { home, proc, get };
}
type App = Awaited<ReturnType<typeof startApp>>;

const posted = async (app: App, key: string, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(250)) {
    const p = await app.get('posted', 3000);
    if (p[key]) return p[key];
  }
  return null;
};

async function windowRun(name: string, flags: string[]) {
  const app = await startApp(name, flags);
  const beacon = await posted(app, 'beacon', 30_000);
  const windows = windowsOf(app.proc.pid);
  const indexer = await app.get('indexer', 8000);
  const health = await app.get('health', 8000);
  return { app, report: { opened: beacon !== null, beacon, windows, indexerWhileOpen: indexer, health, exitCode: app.proc.exitCode, stderr: read(join(app.home, 'stderr.txt')).slice(-1500) } };
}

async function killRun(app: App) {
  const children = await app.get('spawn');
  const mine = () => ps().filter((p) => p.args.includes(app.home) && !p.args.includes('reaper.ts') && p.pid !== app.proc.pid && !p.args.includes('main.ts') && !p.args.includes('server.ts'));
  const brief = (list: ReturnType<typeof ps>) => list.map((p) => ({ pid: p.pid, pgid: p.pgid, args: p.args.replaceAll(app.home, '~').slice(0, 90) }));
  const registered = new Set([children.pty, children.proxy, children.shell, children.browser].filter(Boolean));
  const all = ps();
  const before = mine();
  const appGroup = ps().find((p) => p.pid === app.proc.pid)?.pgid;
  process.kill(app.proc.pid, 'SIGKILL');
  const killedAt = Date.now();
  const inGroups = () => ps().filter((p) => registered.has(p.pgid));
  while (inGroups().length && Date.now() < killedAt + 10_000) await Bun.sleep(100);
  const groupsGoneMs = inGroups().length ? null : Date.now() - killedAt;
  await Bun.sleep(2000);
  const left = mine();
  const report = {
    children,
    appGroup,
    allRunningBefore: registered.size === 4 && [...registered].every((g) => all.some((p) => p.pgid === g)) && ['mark-pty', 'mark-proxy', 'mark-job', 'browser-profile'].every((m) => before.some((p) => p.args.includes(m))),
    ownGroups: before.every((p) => p.pgid !== appGroup),
    before: brief(before),
    groupsGoneMs,
    leftInRegisteredGroups: brief(inGroups()),
    leftAnywhere: brief(left),
    reaperLog: read(join(app.home, 'reaper.log')),
    serverLog: read(join(app.home, 'server.log')).slice(-1500),
  };
  for (const p of left) try { process.kill(p.pid, 'SIGKILL'); } catch {}
  return report;
}

const smoke = Bun.spawnSync([process.execPath, 'start', '--smoke'], { cwd: dir, timeout: 60_000 });
try {
  result.smoke = { exitCode: smoke.exitCode, ...JSON.parse(smoke.stdout.toString().trim().split('\n').at(-1)!) };
} catch {
  result.smoke = { ok: false, exitCode: smoke.exitCode, stderr: smoke.stderr.toString().slice(-1500) };
}
save();

const noWindow = process.env.SPIKE_NO_WINDOW === '1' ? ['--no-window'] : [];

const first = await windowRun('worker', noWindow);
result.windowWorker = first.report;
let app = first.app;
let mode = [...noWindow];
if (!noWindow.length && !(first.report.opened && first.report.indexerWhileOpen.ok)) {
  first.app.proc.kill('SIGKILL');
  const second = await windowRun('child', ['--child']);
  result.windowChild = second.report;
  app = second.app;
  mode = second.report.opened ? ['--child'] : ['--no-window'];
  if (!second.report.opened) {
    app.proc.kill('SIGKILL');
    app = await startApp('headless', ['--no-window']);
  }
}
save();

if (!mode.includes('--no-window')) {
  result.nocturneWk = (await posted(app, 'nocturne', 90_000)) ?? { error: 'the page posted no result in 90 s' };
  save();
}

result.ptyWhileOpen = await app.get('pty');
result.cdp = await app.get('cdp', 120_000);
save();
result.reaper = { mode, ...(await killRun(app)) };
save();

const control = await startApp('control', [...mode, '--no-reaper']);
if (!mode.includes('--no-window')) await posted(control, 'beacon', 30_000);
await control.get('cdp', 120_000);
result.controlWithoutReaper = await killRun(control);
save();

rmSync(root, { recursive: true, force: true });
const { nocturneWk, ...shown } = result;
console.log(JSON.stringify(shown, null, 1));
