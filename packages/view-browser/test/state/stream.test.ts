import { describe, expect, test } from "bun:test";
import { createStream, type StreamSocket } from "../../src/state/stream";
import { tick } from "./fakes";

class FakeSocket implements StreamSocket {
  static all: FakeSocket[] = [];
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.closed = true;
  }
}

function frame(seq: number, body = [1, 2, 3]): ArrayBuffer {
  const b = new Uint8Array(4 + body.length);
  new DataView(b.buffer).setUint32(0, seq, false);
  b.set(body, 4);
  return b.buffer;
}

function setup() {
  FakeSocket.all = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  let n = 0;
  const calls: number[] = [];
  const stream = createStream({
    call: (async () => {
      calls.push(1);
      return { ticket: `T${++n}` };
    }) as never,
    WebSocket: FakeSocket,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    url: (t) => `ws://x/stream?t=${t}`,
  });
  return { stream, timers, calls };
}

describe("stream", () => {
  test("opens with a ticket, arraybuffer, state open", async () => {
    const { stream } = setup();
    expect(stream.state.get()).toBe("connecting");
    await tick();
    const s = FakeSocket.all[0]!;
    expect(s.url).toBe("ws://x/stream?t=T1");
    expect(s.binaryType).toBe("arraybuffer");
    s.onopen!();
    expect(stream.state.get()).toBe("open");
  });

  test("a fresh ticket per attempt, backoff 1s doubling to 15s, resend after reconnect", async () => {
    const { stream, timers } = setup();
    await tick();
    stream.send({ type: "visible", visible: true });
    stream.send({ type: "viewport", w: 800, h: 600, dpr: 2 });
    stream.send({ type: "panes", console: true });
    stream.send({ type: "visible", visible: false });
    const first = FakeSocket.all[0]!;
    first.onopen!();
    expect(first.sent).toEqual([
      { type: "visible", visible: false },
      { type: "viewport", w: 800, h: 600, dpr: 2 },
    ]);
    first.onmessage!({ data: JSON.stringify({ type: "tabs", tabs: [] }) });
    expect(first.sent.at(-1)).toEqual({ type: "panes", console: true });
    first.onclose!();
    expect(stream.state.get()).toBe("disconnected");
    expect(timers.at(-1)!.ms).toBe(1000);
    timers.at(-1)!.fn();
    await tick();
    const second = FakeSocket.all[1]!;
    expect(second.url).toContain("T2");
    second.onclose!();
    expect(timers.at(-1)!.ms).toBe(2000);
    for (let i = 0; i < 6; i++) {
      timers.at(-1)!.fn();
      await tick();
      FakeSocket.all.at(-1)!.onclose!();
    }
    expect(timers.at(-1)!.ms).toBe(15000);
    timers.at(-1)!.fn();
    await tick();
    const last = FakeSocket.all.at(-1)!;
    last.onopen!();
    last.onmessage!({ data: JSON.stringify({ type: "tabs", tabs: [] }) });
    expect(last.sent.length).toBe(3);
    expect(stream.state.get()).toBe("open");
  });

  test("reconnect skips the backoff wait and does nothing while open", async () => {
    const { stream, timers } = setup();
    await tick();
    FakeSocket.all[0]!.onclose!();
    stream.reconnect();
    await tick();
    expect(timers.at(-1)!.cleared).toBe(true);
    expect(FakeSocket.all.length).toBe(2);
    FakeSocket.all[1]!.onopen!();
    stream.reconnect();
    await tick();
    expect(FakeSocket.all.length).toBe(2);
  });

  test("send is dropped while not open", async () => {
    const { stream } = setup();
    await tick();
    stream.send({ type: "activate", tab: "a" });
    const s = FakeSocket.all[0]!;
    s.onopen!();
    expect(s.sent).toEqual([]);
  });

  test("older frames are dropped, unknown messages ignored", async () => {
    const { stream } = setup();
    const got: number[] = [];
    const msgs: string[] = [];
    stream.onFrame((_j, seq) => got.push(seq));
    stream.onMessage((m) => msgs.push(m.type));
    await tick();
    const s = FakeSocket.all[0]!;
    s.onopen!();
    s.onmessage!({ data: frame(5) });
    s.onmessage!({ data: frame(3) });
    s.onmessage!({ data: frame(6) });
    s.onmessage!({ data: JSON.stringify({ type: "mystery" }) });
    s.onmessage!({ data: "not json" });
    s.onmessage!({ data: JSON.stringify({ type: "notice", text: "hi" }) });
    expect(got).toEqual([5, 6]);
    expect(msgs).toEqual(["notice"]);
  });

  test("a rejected ticket is reported and retried", async () => {
    FakeSocket.all = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const errs: unknown[] = [];
    let fail = true;
    const stream = createStream({
      call: (async () => {
        if (fail) throw new Error("no");
        return { ticket: "ok" };
      }) as never,
      WebSocket: FakeSocket,
      setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length),
      clearTimeout: () => {},
      url: (t) => t,
    });
    stream.onTicketError((e) => errs.push(e));
    await tick();
    expect(errs.length).toBe(1);
    expect(stream.state.get()).toBe("disconnected");
    expect(timers[0]!.ms).toBe(1000);
    fail = false;
    timers[0]!.fn();
    await tick();
    expect(FakeSocket.all[0]!.url).toBe("ok");
  });

  test("dispose closes the socket and stops retrying", async () => {
    const { stream, timers } = setup();
    await tick();
    const s = FakeSocket.all[0]!;
    stream.dispose();
    expect(s.closed).toBe(true);
    s.onclose?.();
    expect(timers.length).toBe(0);
  });
});
