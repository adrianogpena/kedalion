export type Call = { path: string; body: unknown; headers: Record<string, string> };

const realFetch = globalThis.fetch;
const realWebSocket = globalThis.WebSocket;
const defined = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

export function stubBrowser(href: string): { storage: Map<string, string>; location: () => URL } {
  const storage = new Map<string, string>();
  let loc = new URL(href);
  Object.defineProperty(globalThis, "location", { get: () => loc, configurable: true });
  defined("history", {
    replaceState(_s: unknown, _t: string, url: string) {
      loc = new URL(url, loc);
    },
  });
  defined("sessionStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  return { storage, location: () => loc };
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function ndjson(lines: string[], opts: { split?: boolean } = {}): Response {
  const text = lines.join("\n") + (lines.length ? "\n" : "");
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      if (opts.split) {
        const mid = Math.floor(text.length / 2);
        c.enqueue(enc.encode(text.slice(0, mid)));
        c.enqueue(enc.encode(text.slice(mid)));
      } else c.enqueue(enc.encode(text));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

export function fakeFetch(handler: (call: Call) => Response | Promise<Response>): { calls: Call[] } {
  const calls: Call[] = [];
  defined("fetch", async (input: string, init?: RequestInit) => {
    const call: Call = {
      path: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    return handler(call);
  });
  return { calls };
}

export function restoreFetch(): void {
  defined("fetch", realFetch);
}

export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.onopen?.();
  }
  message(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code = 1006, reason = ""): void {
    this.onclose?.({ code, reason });
  }
}

export function installFakeWebSocket(): void {
  FakeWebSocket.instances = [];
  defined("WebSocket", FakeWebSocket);
}

export function restoreWebSocket(): void {
  defined("WebSocket", realWebSocket);
}

export async function waitFor(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
}
