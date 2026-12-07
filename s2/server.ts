// Runs in a Worker (default) or as a child process. The main thread may be blocked in webview_run,
// so nothing here goes through it (no console.log: a Worker's console is proxied by the main thread).
import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, renameSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { type Cdp, launch, measure } from './cdp.ts';

const home = process.env.SPIKE_HOME!;
const log = (m: string) => appendFileSync(join(home, 'server.log'), `${Date.now()} ${m}\n`);
const nocturne = join(import.meta.dir, '..', 's5');

const indexer = new Worker(new URL('./indexer.ts', import.meta.url).href);
const asked = new Map<number, (v: any) => void>();
indexer.onmessage = (e: MessageEvent) => asked.get(e.data.id)?.(e.data);
indexer.onerror = (e) => log(`indexer error: ${e.message}`);
let nextId = 1;
const askIndexer = (n: number) =>
  Promise.race([
    new Promise<any>((resolve) => {
      const id = nextId++;
      asked.set(id, resolve);
      indexer.postMessage({ id, n });
    }),
    Bun.sleep(5000).then(() => null),
  ]);

const reaperIn =
  process.env.SPIKE_REAPER === '1'
    ? Bun.spawn([process.execPath, join(import.meta.dir, 'reaper.ts'), join(home, 'reaper.log')], {
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      }).stdin
    : null;
const register = (pgid: number) => {
  reaperIn?.write(`add ${pgid}\n`);
  reaperIn?.flush();
};

async function until(test: () => boolean, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (test()) return true;
  return test();
}

function openPty(argv: string[]) {
  let text = '';
  const dec = new TextDecoder();
  const proc = Bun.spawn(argv, { env: { ...process.env, PS1: '$ ' }, terminal: { cols: 80, rows: 24, data: (_t, d) => void (text += dec.decode(d, { stream: true })) } });
  return { proc, term: proc.terminal!, text: () => text };
}

async function ptyCheck() {
  const p = openPty(['/bin/sh']);
  p.term.write('echo spike-$((40+2))\n');
  const echo = await until(() => p.text().includes('spike-42'), 5000);
  p.term.write('stty size\n');
  const before = await until(() => /24 80/.test(p.text()), 5000);
  p.term.resize(132, 43);
  p.term.write('stty size\n');
  const resized = await until(() => /43 132/.test(p.text()), 5000);
  p.term.write('exit 7\n');
  const exitCode = await Promise.race([p.proc.exited, Bun.sleep(5000).then(() => 'timeout')]);
  return { ok: echo && before && resized && exitCode === 7, echo, before, resized, exitCode };
}

const chromePath = () =>
  process.env.SPIKE_CHROME ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((p) => existsSync(p))!;
const chromeFlags = process.env.SPIKE_CHROME_FLAGS?.split(' ') ?? [];

let browser: Cdp | null = null;

async function cdpCheck() {
  browser = launch(chromePath(), join(home, 'browser-profile'), chromeFlags);
  register(browser.child.pid!);
  return { exe: chromePath(), pid: browser.child.pid, ...(await measure(browser, server.port!)) };
}

/** The children the reaper must end: a pty that ignores SIGHUP, a kubectl proxy stand-in, the browser. */
async function spawnChildren() {
  const pty = openPty(['/bin/sh', '-c', `trap '' HUP; echo up; while :; do sleep 1; done # ${home}/mark-pty`]);
  register(pty.proc.pid);
  const proxy = Bun.spawn([process.execPath, join(import.meta.dir, 'proxy-standin.ts'), `${home}/mark-proxy`], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
  register(proxy.pid);
  // An interactive shell gives each job its own process group, which the app never sees.
  const shell = openPty(['/bin/bash', '--norc', '-i']);
  register(shell.proc.pid);
  shell.term.write(`(trap '' HUP; exec ${process.execPath} ${join(import.meta.dir, 'proxy-standin.ts')} ${home}/mark-job) &\n`);
  await Bun.sleep(1500);
  return { ok: true, pty: pty.proc.pid, proxy: proxy.pid, shell: shell.proc.pid, browser: browser?.child.pid ?? null };
}

const posted: Record<string, unknown> = {};

const windowPage = `<!doctype html><meta charset=utf-8><title>S2</title><style>body{margin:0}iframe{border:0;display:block}</style>
<script type=module>
const post=(n,b)=>fetch('/posted/'+n,{method:'POST',body:JSON.stringify(b)});
await post('beacon',{ua:navigator.userAgent,w:innerWidth,h:innerHeight,visibility:document.visibilityState});
try{
  const out=[];
  for(const width of [1280,600]){
    const f=document.createElement('iframe');f.width=width;f.height=800;f.src='/nocturne/index.html';
    const loaded=new Promise(r=>f.onload=r);document.body.replaceChildren(f);await loaded;
    const s=f.contentDocument.createElement('script');s.src='/probe.js';
    const ready=new Promise((r,j)=>{s.onload=r;s.onerror=j});f.contentDocument.head.append(s);await ready;
    await new Promise(r=>setTimeout(r,1500));
    for(const theme of ['ink','dusk','slate','paper'])out.push({width,theme,...await f.contentWindow.nocturneProbe(theme)});
  }
  await post('nocturne',out);
}catch(e){await post('nocturne',{error:String(e?.stack??e)})}
</script>`;

const routes: Record<string, () => unknown> = {
  health: () => ({ ok: true, mainThread: Bun.isMainThread, pid: process.pid }),
  sqlite: () => {
    const db = new Database(join(home, 'spike.db'));
    const mode = (db.query('PRAGMA journal_mode=WAL').get() as { journal_mode: string }).journal_mode;
    db.exec('CREATE TABLE IF NOT EXISTS t(a); INSERT INTO t VALUES(1)');
    const wal = existsSync(join(home, 'spike.db-wal'));
    db.close();
    return { ok: mode === 'wal' && wal, mode, wal };
  },
  pty: ptyCheck,
  oracledb: async () => {
    const o = (await import('oracledb')).default as any;
    return { ok: o.thin === true && typeof o.getConnection === 'function', version: o.versionString, thin: o.thin };
  },
  indexer: async () => {
    const r = await askIndexer(1000);
    return { ok: r?.sum === 500500 && r.mainThread === false, answer: r };
  },
  cdp: cdpCheck,
  spawn: spawnChildren,
  posted: () => posted,
};

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  idleTimeout: 120,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && path.startsWith('/posted/')) {
      posted[path.slice(8)] = await req.json();
      return Response.json({ ok: true });
    }
    if (path === '/window') return html(windowPage);
    if (path === '/frame-outer') return html(`<body>outer<iframe src="http://localhost:${server.port}/frame-inner"></iframe>`);
    if (path === '/frame-inner') return html('<body>inner');
    if (path === '/probe.js') return new Response(Bun.file(join(nocturne, 'probe.js')));
    if (path.startsWith('/nocturne/')) {
      const file = normalize(join(nocturne, path));
      return file.startsWith(join(nocturne, 'nocturne')) && existsSync(file) ? new Response(Bun.file(file)) : new Response(null, { status: 404 });
    }
    const route = routes[path.slice(1)];
    if (!route) return new Response(null, { status: 404 });
    try {
      return Response.json(await route());
    } catch (e) {
      log(`${path}: ${(e as Error).stack}`);
      return Response.json({ ok: false, error: String(e) });
    }
  },
});
writeFileSync(join(home, 'port.tmp'), String(server.port));
renameSync(join(home, 'port.tmp'), join(home, 'port'));
