// Spike WK app: webview window on the main thread, server in a Worker (as s2/main.ts).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.argv[2]!;
mkdirSync(home, { recursive: true });
const serverUrl = new URL('./server.ts', import.meta.url);
const env = { ...process.env, WK_HOME: home } as Record<string, string>;
new Worker(serverUrl.href, { env }).onerror = (e) => console.error('server worker:', e.message);

const portFile = join(home, 'port');
const deadline = Date.now() + 20_000;
while (!existsSync(portFile)) {
  if (Date.now() > deadline) {
    console.error('server did not report a port');
    process.exit(1);
  }
  await Bun.sleep(50);
}
const { Webview } = await import('webview-bun');
const win = new Webview(false, { width: 1300, height: 860, hint: 0 });
win.title = 'Kedalion Spike WK';
win.navigate(`http://127.0.0.1:${readFileSync(portFile, 'utf8')}/h`);
win.run();
process.exit(0);
