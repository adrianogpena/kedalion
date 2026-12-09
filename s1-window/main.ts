// bun main.ts <mode>: endsession | close | crash | logoff. Writes phase-<mode>.json (except logoff, which waits for a real logoff).
import { FFIType, JSCallback, ptr } from 'bun:ffi';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dir, log, setRun } from './log.ts';
import { ENDSESSION_LOGOFF, kernel, user, WM_CLOSE, WM_ENDSESSION, WM_QUERYENDSESSION } from './win32.ts';

const mode = process.argv[2] ?? 'endsession';
setRun(`${mode}-${process.pid}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const startedAt = Date.now();
const tick = Number(kernel.GetTickCount64());
log('main', 'start', { mode, processStartIso: new Date(startedAt - process.uptime() * 1000).toISOString(), osBootIso: new Date(Date.now() - tick).toISOString(), tickCount64: tick });

const ctrl = new JSCallback(
  (type: number) => {
    const name = ({ 0: 'CTRL_C', 1: 'CTRL_BREAK', 2: 'CTRL_CLOSE', 5: 'CTRL_LOGOFF', 6: 'CTRL_SHUTDOWN' } as Record<number, string>)[type] ?? `CTRL_${type}`;
    log('console', `${name}_EVENT`, { type });
    return 0;
  },
  { args: [FFIType.u32], returns: FFIType.i32, threadsafe: true },
);
const ctrlOk = kernel.SetConsoleCtrlHandler(ctrl.ptr as never, 1);
log('main', 'ctrl-handler', { registered: ctrlOk !== 0 });

const wsState = { opened: 0, closed: 0, lastBeat: 0 };
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req, srv) {
    if (new URL(req.url).pathname === '/ws') return srv.upgrade(req) ? undefined : new Response('upgrade failed', { status: 400 });
    return new Response(`<!doctype html><title>S1 spike</title><body style="background:#222;color:#eee;font:16px sans-serif"><h3>S1 window spike (${mode})</h3><pre id=o></pre><script>
const ws = new WebSocket('ws://' + location.host + '/ws');
ws.onopen = () => { document.getElementById('o').textContent = 'ws open'; setInterval(() => ws.send('beat'), 300); };
ws.onclose = () => { document.getElementById('o').textContent = 'ws closed'; };
</script>`, { headers: { 'content-type': 'text/html' } });
  },
  websocket: {
    open() {
      wsState.opened++;
      log('main', 'ws-open');
    },
    message() {
      wsState.lastBeat = Date.now();
    },
    close(_ws, code) {
      wsState.closed++;
      log('main', 'ws-close', { code });
    },
  },
});

const worker = new Worker(new URL('./worker.ts', import.meta.url).href);
const messages: Record<string, unknown>[] = [];
let closed = false;
worker.onmessage = (e) => {
  messages.push(e.data);
  if (e.data.closed) closed = true;
};
let hwnd = 0n;
worker.postMessage({ url: `http://127.0.0.1:${server.port}/`, title: `S1 spike ${mode}`, run: `${mode}-${process.pid}` });
for (let i = 0; i < 100 && !hwnd; i++) {
  await sleep(100);
  const m = messages.find((x) => x.hwnd);
  if (m) hwnd = BigInt(m.hwnd as string);
  if (messages.some((x) => x.error)) break;
}
if (!hwnd) {
  log('main', 'no-window', { messages });
  writeFileSync(join(dir, `phase-${mode}.json`), JSON.stringify({ mode, error: 'no window', messages }, null, 1));
  process.exit(2);
}
for (let i = 0; i < 50 && !wsState.opened; i++) await sleep(100);
await sleep(500);

const out: Record<string, unknown> = { mode, hwnd: hwnd.toString(), wsOpened: wsState.opened };
const sendTimeout = (msg: number, wp: bigint, lp: bigint) => {
  const res = Buffer.alloc(8);
  const ret = user.SendMessageTimeoutW(hwnd, msg, wp, lp, 2, 3000, ptr(res));
  return { returned: Number(ret), result: Number(res.readBigUInt64LE()) };
};

if (mode === 'endsession') {
  out.queryEndSession = sendTimeout(WM_QUERYENDSESSION, 0n, BigInt(ENDSESSION_LOGOFF));
  out.endSessionCancelled = sendTimeout(WM_ENDSESSION, 0n, BigInt(ENDSESSION_LOGOFF));
  await sleep(300);
  out.isWindowAfter = user.IsWindow(hwnd);
  out.closedAfter = closed;
} else if (mode === 'close') {
  out.postClose = user.PostMessageW(hwnd, WM_CLOSE, 0n, 0n);
  for (let i = 0; i < 30 && !closed; i++) await sleep(100);
  out.closedAfter = closed;
  out.isWindowAfter = user.IsWindow(hwnd);
} else if (mode === 'crash') {
  const ps = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='msedgewebview2.exe'" | ForEach-Object { $_.ProcessId }`;
  const pids = Bun.spawnSync(['powershell.exe', '-NoProfile', '-Command', ps]).stdout.toString().split(/\s+/).filter(Boolean);
  out.childPids = pids;
  const wsClosedBefore = wsState.closed;
  const killed = pids.map((p) => Bun.spawnSync(['taskkill', '/F', '/T', '/PID', p]).exitCode);
  out.taskkillExit = killed;
  log('main', 'killed-webview2', { pids });
  for (let i = 0; i < 50 && !(wsState.closed > wsClosedBefore); i++) await sleep(100);
  out.wsClosedAfterKill = wsState.closed > wsClosedBefore;
  out.isWindowAfter = user.IsWindow(hwnd);
  out.runReturned = closed;
  await sleep(1000);
  out.runReturnedAfter1s = closed;
}

if (mode === 'logoff') {
  log('main', 'waiting', { hwnd: hwnd.toString(), url: `http://127.0.0.1:${server.port}/` });
  await new Promise(() => {});
} else {
  writeFileSync(join(dir, `phase-${mode}.json`), JSON.stringify(out, null, 1));
  log('main', 'phase-done', out);
  process.exit(0);
}
