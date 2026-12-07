// Minimal CDP client over --remote-debugging-pipe (fd 3 in, fd 4 out, NUL-terminated JSON).
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

type Msg = { id?: number; method?: string; params?: any; sessionId?: string; result?: any; error?: { message: string } };

export class Cdp {
  #next = 1;
  #waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  #chunks: Buffer[] = [];
  events: Msg[] = [];
  constructor(readonly child: ChildProcess) {
    const out = child.stdio[4] as Readable;
    out.on('data', (chunk: Buffer) => {
      let from = 0;
      for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
        this.#chunks.push(chunk.subarray(from, at));
        this.#onMessage(JSON.parse(Buffer.concat(this.#chunks).toString('utf8')));
        this.#chunks = [];
        from = at + 1;
      }
      if (from < chunk.length) this.#chunks.push(chunk.subarray(from));
    });
    const fail = () => {
      for (const w of this.#waiting.values()) w.reject(new Error('pipe closed'));
      this.#waiting.clear();
    };
    out.on('close', fail);
    child.on('exit', fail);
    child.on('error', fail);
    out.on('error', fail);
    (child.stdio[3] as Writable).on('error', fail);
  }
  #onMessage(m: Msg) {
    if (m.id === undefined) return void this.events.push(m);
    const w = this.#waiting.get(m.id);
    this.#waiting.delete(m.id);
    if (m.error) w?.reject(new Error(m.error.message));
    else w?.resolve(m.result);
  }
  send(method: string, params: object = {}, sessionId?: string, timeoutMs = 15_000): Promise<any> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`${method}: no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      this.#waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
}

export function launch(exe: string, profile: string, extra: string[] = []): Cdp {
  const child = spawn(
    exe,
    ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, `--disk-cache-size=${256 << 20}`, '--remote-debugging-pipe', ...extra, 'about:blank'],
    { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  return new Cdp(child);
}

const waitEvent = async (cdp: Cdp, test: (m: Msg) => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) {
    const hit = cdp.events.find(test);
    if (hit) return hit;
  }
  return undefined;
};

/** The channel criteria of S1: 1,000 round trips and a cross-site iframe attach. */
export async function measure(cdp: Cdp, port: number) {
  const version = await cdp.send('Browser.getVersion');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  const times: number[] = [];
  let wrong = 0;
  for (let i = 0; i < 1000; i++) {
    const t = performance.now();
    const r = await cdp.send('Runtime.evaluate', { expression: `${i}+1` }, sessionId);
    times.push(performance.now() - t);
    if (r.result.value !== i + 1) wrong++;
  }
  times.sort((a, b) => a - b);
  const big = await cdp.send('Runtime.evaluate', { expression: `'x'.repeat(5e6)`, returnByValue: true }, sessionId);

  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/frame-outer` }, sessionId);
  const isFrame = (m: Msg) => m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe';
  let how = 'auto';
  let frame = await waitEvent(cdp, isFrame, 8000);
  if (!frame) {
    how = 'explicit';
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    const made = await waitEvent(cdp, (m) => m.method === 'Target.targetCreated' && m.params.targetInfo.type === 'iframe', 5000);
    if (made) {
      const s = await cdp.send('Target.attachToTarget', { targetId: made.params.targetInfo.targetId, flatten: true });
      frame = { params: { sessionId: s.sessionId } };
    }
  }
  let frameText: string | null = null;
  if (frame)
    for (const end = Date.now() + 5000; Date.now() < end && frameText !== 'inner'; await Bun.sleep(100))
      frameText = (await cdp.send('Runtime.evaluate', { expression: `document.body?.textContent?.trim()` }, frame.params.sessionId)).result.value ?? null;

  const roundTrips = { done: times.length, wrong, p50: times[500], p95: times[950], max: times[999] };
  const iframe = { how: frame ? how : 'none', frameText };
  return {
    ok: wrong === 0 && big.result.value.length === 5e6 && frameText === 'inner',
    browser: version.product,
    roundTrips,
    bigMessageChars: big.result.value.length,
    iframe,
  };
}
