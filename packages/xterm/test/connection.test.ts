import { describe, expect, test } from "bun:test";
import { encodeControl, type ServerControl } from "@kedalion/contract/terminal-protocol";
import { backoffMs, createConnection, socketUrl, type ConnectionStatus, type SocketLike } from "../src/connection";

class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 1;
  sent: (string | Uint8Array)[] = [];
  closedWith: number | undefined;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  constructor(readonly url: string) {}
  send(d: string | Uint8Array) {
    this.sent.push(d);
  }
  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
  }
  serverControl(msg: ServerControl) {
    this.onmessage?.({ data: encodeControl(msg) });
  }
  serverBytes(b: number[]) {
    this.onmessage?.({ data: new Uint8Array(b).buffer });
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup(openImpl?: () => Promise<{ session: string; ticket: string }>) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; id: number; cleared: boolean }[] = [];
  const statuses: ConnectionStatus[] = [];
  const events: string[] = [];
  const outputs: number[][] = [];
  let opens = 0;
  const conn = createConnection(
    {
      open: openImpl ?? (async () => ({ session: "s1", ticket: `t${++opens}` })),
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      setTimer: (fn, ms) => {
        const t = { fn, ms, id: timers.length, cleared: false };
        timers.push(t);
        return t.id;
      },
      clearTimer: (id) => {
        const t = timers[id as number];
        if (t) t.cleared = true;
      },
      baseUrl: "ws://h",
    },
    {
      onOutput: (d) => outputs.push([...d]),
      onHello: (h) => events.push(`hello:${h.cols}x${h.rows}`),
      onExit: (c) => events.push(`exit:${c}`),
      onTitle: (t) => events.push(`title:${t}`),
      onStatus: (s) => statuses.push(s),
    },
  );
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { conn, sockets, timers, statuses, events, outputs, flush };
}

describe("backoff", () => {
  test("min(5000, 500 * 2^n)", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(backoffMs)).toEqual([500, 1000, 2000, 4000, 5000, 5000, 5000]);
  });
});

describe("socketUrl", () => {
  test("path and ticket", () => {
    expect(socketUrl("a b", "ws://h")).toBe("ws://h/api/terminal/socket?t=a%20b");
  });
});

describe("connection", () => {
  test("hello opens the connection and input flows as bytes", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    const s = t.sockets[0]!;
    expect(s.url).toBe("ws://h/api/terminal/socket?t=t1");
    expect(s.binaryType).toBe("arraybuffer");
    expect(t.conn.sendInput(new Uint8Array([1]))).toBe(false);
    s.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    expect(t.conn.status()).toBe("open");
    expect(t.events).toEqual(["hello:80x24"]);
    expect(t.conn.sendInput(new Uint8Array([65]))).toBe(true);
    expect(t.conn.sendControl({ type: "visible", visible: true })).toBe(true);
    expect(s.sent[0]).toEqual(new Uint8Array([65]));
    expect(s.sent[1]).toBe('{"type":"visible","visible":true}');
    s.serverBytes([104, 105]);
    expect(t.outputs).toEqual([[104, 105]]);
    s.serverControl({ type: "title", title: "x" });
    expect(t.events).toContain("title:x");
  });

  test("transport close reconnects with backoff and discards typed keys", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    t.sockets[0]!.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    t.sockets[0]!.serverClose(1006);
    expect(t.conn.status()).toBe("reconnecting");
    expect(t.timers.at(-1)!.ms).toBe(500);
    expect(t.conn.sendInput(new Uint8Array([1]))).toBe(false);
    t.timers.at(-1)!.fn();
    await t.flush();
    const s2 = t.sockets[1]!;
    expect(s2.url).toContain("t=t2");
    s2.serverClose(1006);
    expect(t.timers.at(-1)!.ms).toBe(1000);
    t.timers.at(-1)!.fn();
    await t.flush();
    t.sockets[2]!.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    expect(t.conn.status()).toBe("open");
    expect(t.sockets.flatMap((s) => s.sent)).toEqual([]);
    t.sockets[2]!.serverClose(1006);
    expect(t.timers.at(-1)!.ms).toBe(500);
  });

  test("open failure retries with backoff capped at 5000", async () => {
    let n = 0;
    const t = setup(async () => {
      n++;
      throw new Error("down");
    });
    t.conn.start();
    await t.flush();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      delays.push(t.timers.at(-1)!.ms);
      t.timers.at(-1)!.fn();
      await t.flush();
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 5000, 5000]);
    expect(n).toBe(7);
    expect(t.conn.status()).toBe("reconnecting");
  });

  test("4001 reconnects at once", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    t.sockets[0]!.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    t.sockets[0]!.serverClose(4001);
    expect(t.timers.at(-1)!.ms).toBe(0);
    t.timers.at(-1)!.fn();
    await t.flush();
    expect(t.sockets).toHaveLength(2);
  });

  test("1008 ends, 1000 detaches, neither reconnects", async () => {
    const a = setup();
    a.conn.start();
    await a.flush();
    a.sockets[0]!.serverClose(1008);
    expect(a.conn.status()).toBe("ended");
    expect(a.timers).toHaveLength(0);
    const b = setup();
    b.conn.start();
    await b.flush();
    b.sockets[0]!.serverClose(1000);
    expect(b.conn.status()).toBe("detached");
    expect(b.timers).toHaveLength(0);
    b.conn.retry();
    await b.flush();
    expect(b.sockets).toHaveLength(2);
  });

  test("exit keeps the status exited and does not reconnect", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    const s = t.sockets[0]!;
    s.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    s.serverControl({ type: "exit", code: 3 });
    s.serverClose(1000);
    expect(t.conn.status()).toBe("exited");
    expect(t.events).toContain("exit:3");
    expect(t.timers).toHaveLength(0);
    expect(t.conn.sendInput(new Uint8Array([1]))).toBe(false);
  });

  test("destroy while open is in flight closes the orphan session", async () => {
    let release!: (v: { session: string; ticket: string }) => void;
    const t = setup(() => new Promise((r) => (release = r)));
    t.conn.start();
    t.conn.destroy();
    release({ session: "s9", ticket: "tx" });
    await t.flush();
    const orphan = t.sockets[0]!;
    orphan.onopen?.({});
    expect(orphan.sent).toEqual(['{"type":"close"}']);
    expect(orphan.closedWith).toBe(1000);
  });

  test("destroy closes the socket and stops retries", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    const s = t.sockets[0]!;
    s.serverControl({ type: "hello", session: "s1", cols: 80, rows: 24 });
    t.conn.destroy();
    expect(s.closedWith).toBe(1000);
    expect(t.timers).toHaveLength(0);
  });

  test("malformed control frames are ignored", async () => {
    const t = setup();
    t.conn.start();
    await t.flush();
    const s = t.sockets[0]!;
    s.onmessage?.({ data: "{not json" });
    s.onmessage?.({ data: '{"type":"hello"}' });
    expect(t.events).toEqual([]);
    expect(t.conn.status()).toBe("connecting");
  });
});
