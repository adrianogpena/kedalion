// Spike S2 app. Modes:
//   --smoke                     server Worker up, checks, exit
//   --home <dir>                webview window on the main thread, server in a Worker
//     --child                   server as a child process instead of a Worker
//     --no-window               keep the process alive without a window
//     --no-reaper               control run for the reaper measurement
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const homeAt = args.indexOf('--home');
const home = homeAt >= 0 ? args[homeAt + 1]! : join(import.meta.dir, '.home-smoke');
mkdirSync(home, { recursive: true });

const serverUrl = new URL('./server.ts', import.meta.url);
const env = { ...process.env, SPIKE_HOME: home, SPIKE_REAPER: has('--no-reaper') ? '0' : '1' } as Record<string, string>;

if (has('--child')) Bun.spawn([process.execPath, Bun.fileURLToPath(serverUrl)], { env, stdio: ['ignore', 'ignore', 'ignore'] });
else new Worker(serverUrl.href, { env }).onerror = (e) => console.error('server worker:', e.message);

const portFile = join(home, 'port');
const deadline = Date.now() + 20_000;
while (!existsSync(portFile)) {
  if (Date.now() > deadline) {
    console.error('server did not report a port');
    process.exit(1);
  }
  await Bun.sleep(50);
}
const base = `http://127.0.0.1:${readFileSync(portFile, 'utf8')}`;

if (has('--smoke')) {
  const out: Record<string, unknown> = {};
  let ok = true;
  for (const name of ['health', 'sqlite', 'pty', 'oracledb', 'indexer']) {
    const r = await fetch(`${base}/${name}`).then((x) => x.json() as Promise<{ ok: boolean }>).catch((e) => ({ ok: false, error: String(e) }));
    out[name] = r;
    ok &&= r.ok;
  }
  console.log(JSON.stringify({ ok, bun: Bun.version, ...out }));
  process.exit(ok ? 0 : 1);
}

if (has('--no-window')) {
  setInterval(() => {}, 1 << 30);
} else {
  const { Webview } = await import('webview-bun');
  const win = new Webview(false, { width: 1300, height: 860, hint: 0 });
  win.title = 'Kedalion Spike S2';
  win.navigate(`${base}/window`);
  win.run();
  process.exit(0);
}
