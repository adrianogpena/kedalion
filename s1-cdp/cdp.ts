// CDP client over --remote-debugging-pipe (fd 3 in, fd 4 out, NUL-terminated JSON) on Windows.
import { spawn, type ChildProcess } from 'node:child_process';

type Msg = { id?: number; method?: string; params?: any; sessionId?: string; result?: any; error?: { message: string } };
type Rd = { on(ev: string, fn: (...a: any[]) => void): any };
type Wr = { write(d: string): any; on(ev: string, fn: (...a: any[]) => void): any };

export const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => Bun.file(p).size > 0)!;

export class Cdp {
  #next = 1;
  #waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  #chunks: Buffer[] = [];
  events: Msg[] = [];
  listeners: ((m: Msg) => void)[] = [];
  traceBytes = 0;
  traceChunks = 0;
  errors: string[] = [];
  constructor(readonly pid: number, readonly out: Rd, readonly inp: Wr, onExit: (fn: () => void) => void) {
    out.on('data', (chunk: Buffer) => {
      let from = 0;
      for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
        this.#chunks.push(chunk.subarray(from, at));
        const text = Buffer.concat(this.#chunks).toString('utf8');
        this.#chunks = [];
        from = at + 1;
        this.#onMessage(text);
      }
      if (from < chunk.length) this.#chunks.push(chunk.subarray(from));
    });
    const fail = (e?: any) => {
      if (e) this.errors.push(String(e));
      for (const w of this.#waiting.values()) w.reject(new Error('pipe closed'));
      this.#waiting.clear();
    };
    out.on('close', () => fail());
    out.on('error', fail);
    inp.on('error', fail);
    onExit(() => fail());
  }
  #onMessage(text: string) {
    let m: Msg;
    if (text.startsWith('{"method":"Tracing.dataCollected"')) {
      this.traceBytes += text.length;
      this.traceChunks++;
      return;
    }
    try {
      m = JSON.parse(text);
    } catch (e) {
      this.errors.push(`bad json (${text.length} chars)`);
      return;
    }
    if (m.id === undefined) {
      this.events.push(m);
      for (const l of this.listeners) l(m);
      return;
    }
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
      this.inp.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
  async waitEvent(test: (m: Msg) => boolean, ms: number) {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) {
      const hit = this.events.find(test);
      if (hit) return hit;
    }
    return undefined;
  }
}

export const edgeArgs = (profile: string, extra: string[] = []) => [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${profile}`,
  ...extra,
  'about:blank',
];

/** Spawn with node:child_process extra stdio fds 3/4. */
export function launchNode(profile: string, extra: string[] = []): Cdp {
  const child: ChildProcess = spawn(EDGE, edgeArgs(profile, ['--remote-debugging-pipe', ...extra]), {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.on('error', () => {});
  return new Cdp(child.pid!, child.stdio[4] as any, child.stdio[3] as any, (fn) => child.on('exit', fn));
}

/** Spawn with Bun.spawn and extra pipes; throws when Bun cannot pass the handles. */
export function launchBun(profile: string, extra: string[] = []): Cdp {
  const proc = Bun.spawn([EDGE, ...edgeArgs(profile, ['--remote-debugging-pipe', ...extra])], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] as any,
  });
  const p: any = proc;
  const s3 = p.stdio?.[3];
  const s4 = p.stdio?.[4];
  if (!s3 || !s4) {
    proc.kill();
    throw new Error(`Bun.spawn gave no fd 3/4 (stdio=${JSON.stringify(Object.keys(p.stdio ?? {}))})`);
  }
  throw new Error('Bun.spawn exposes fd 3/4 as web streams; not wired (unexpected)');
}

export async function median(a: number[]) {
  const s = [...a].sort((x, y) => x - y);
  return { p50: s[Math.floor(s.length * 0.5)], p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1] };
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
