import { describe, expect, test } from "bun:test";
import type { Pty } from "@kedalion/platform/pty";
import { createSessions, cwdFromOsc7, type Sink } from "../src/sessions";

class FakePty implements Pty {
  pid = 1;
  written: string[] = [];
  size = [0, 0];
  killed = false;
  private data: Array<(d: string) => void> = [];
  private exit: Array<(c: number | null) => void> = [];
  write(d: string) {
    this.written.push(d);
  }
  resize(c: number, r: number) {
    this.size = [c, r];
  }
  kill() {
    this.killed = true;
  }
  onData(cb: (d: string) => void) {
    this.data.push(cb);
    return () => {};
  }
  onExit(cb: (c: number | null) => void) {
    this.exit.push(cb);
    return () => {};
  }
  emit(text: string) {
    for (const cb of this.data) cb(text);
  }
  end(code: number | null) {
    for (const cb of this.exit) cb(code);
  }
}

class FakeSink implements Sink {
  frames: Array<string | Uint8Array> = [];
  closed: [number, string] | null = null;
  buffered = 0;
  send(f: string | Uint8Array) {
    this.frames.push(f);
  }
  bufferedAmount() {
    return this.buffered;
  }
  close(code: number, reason: string) {
    this.closed = [code, reason];
  }
  get text() {
    return this.frames.map((f) => (typeof f === "string" ? f : new TextDecoder().decode(f))).join("");
  }
  controls() {
    return this.frames.filter((f): f is string => typeof f === "string").map((f) => JSON.parse(f));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 20));

function setup(max = 100) {
  const ptys: FakePty[] = [];
  const sessions = createSessions({
    spawn: () => {
      const p = new FakePty();
      ptys.push(p);
      return p;
    },
    max,
    scrollback: () => 100,
  });
  const make = (extra: Partial<Parameters<typeof sessions.create>[0]> = {}) =>
    sessions.create({ argv: ["sh"], cwd: "/tmp", env: {}, cols: 80, rows: 24, label: "t", ...extra });
  return { sessions, ptys, make };
}

describe("cwdFromOsc7", () => {
  test("parses", () => {
    expect(cwdFromOsc7("file://localhost/home/a%20b")).toBe("/home/a b");
    expect(cwdFromOsc7("file://localhost/C:/x")).toBe("C:\\x");
    expect(cwdFromOsc7("file://localhost/C:")).toBe("C:\\");
    expect(cwdFromOsc7("http://x/y")).toBeNull();
    expect(cwdFromOsc7(`file://h/${"a".repeat(5000)}`)).toBeNull();
  });
});

describe("sessions", () => {
  test("create: id, label cut, meta limit, unknown id", () => {
    const { sessions, make } = setup();
    const s = make({ label: "x".repeat(200) });
    expect(s.id).toMatch(/^[0-9a-f]{16}$/);
    expect(s.label.length).toBe(80);
    expect(() => make({ meta: { a: "x".repeat(5000) } })).toThrow("Session metadata is too large");
    expect(() => sessions.info("nope")).toThrow("No such terminal session");
    try {
      sessions.label("nope", "x");
    } catch (e) {
      expect((e as { code: string }).code).toBe("terminalSession");
    }
  });

  test("attach order: hello, replay, title, then live output", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    ptys[0]!.emit("\x1b]0;my title\x07hello");
    const sink = new FakeSink();
    sessions.attach(s.id, sink, "interactive");
    ptys[0]!.emit(" world");
    await tick();
    expect(sink.controls()[0]).toEqual({ type: "hello", session: s.id, cols: 80, rows: 24 });
    expect(sink.frames[1]).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(sink.frames[1] as Uint8Array)).toContain("hello");
    expect(sink.controls()[1]).toEqual({ type: "title", title: "my title" });
    expect(sink.text).toContain(" world");
    expect(sink.text.indexOf("hello")).toBeLessThan(sink.text.lastIndexOf(" world"));
  });

  test("replay and live never overlap", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    ptys[0]!.emit("AAA");
    const sink = new FakeSink();
    sessions.attach(s.id, sink, "preview");
    await tick();
    ptys[0]!.emit("BBB");
    await tick();
    const binary = sink.frames.filter((f) => f instanceof Uint8Array).map((f) => new TextDecoder().decode(f as Uint8Array));
    expect(binary.length).toBe(2);
    expect(binary[0]).toContain("AAA");
    expect(binary[0]).not.toContain("BBB");
    expect(binary[1]).toBe("BBB");
  });

  test("second interactive attach replaces the first; previews cannot write", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    const a = new FakeSink();
    const b = new FakeSink();
    const p = new FakeSink();
    sessions.attach(s.id, a, "interactive");
    sessions.attach(s.id, b, "interactive");
    sessions.attach(s.id, p, "preview");
    expect(a.closed).not.toBeNull();
    sessions.write(s.id, "x", a);
    sessions.write(s.id, "y", p);
    sessions.write(s.id, "z", b);
    expect(ptys[0]!.written).toEqual(["z"]);
    sessions.resize(s.id, 100, 30, p);
    sessions.resize(s.id, 100, 30, b);
    expect(ptys[0]!.size).toEqual([100, 30]);
    expect(sessions.info(s.id).viewers).toEqual({ interactive: true, previews: 1 });
  });

  test("exit: viewers get exit once; last detach removes the session", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    const sink = new FakeSink();
    sessions.attach(s.id, sink, "interactive");
    await tick();
    ptys[0]!.end(3);
    await tick();
    expect(sink.controls().filter((c) => c.type === "exit")).toEqual([{ type: "exit", code: 3 }]);
    sessions.write(s.id, "x", sink);
    expect(ptys[0]!.written).toEqual([]);
    sessions.detach(s.id, sink);
    expect(sessions.list()).toEqual([]);
  });

  test("late attach to an exited session gets exit", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    const keep = new FakeSink();
    sessions.attach(s.id, keep, "preview");
    ptys[0]!.end(null);
    await tick();
    const late = new FakeSink();
    sessions.attach(s.id, late, "preview");
    await tick();
    expect(late.controls().at(-1)).toEqual({ type: "exit", code: null });
  });

  test("cap: exited sessions without viewers are reaped, else terminalLimit", () => {
    const { sessions, ptys, make } = setup(2);
    make();
    make();
    expect(() => make()).toThrow("Too many terminal sessions");
    ptys[0]!.end(0);
    expect(() => make()).not.toThrow();
    expect(sessions.list().length).toBe(2);
  });

  test("OSC 7 sets cwd, OSC 133 C and D set running", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    ptys[0]!.emit("\x1b]7;file://localhost/var/x\x07\x1b]133;C\x07");
    await tick();
    expect(sessions.cwdOf(s.id)).toBe("/var/x");
    expect(sessions.info(s.id).running).toBe(true);
    ptys[0]!.emit("\x1b]133;D;0\x07");
    await tick();
    expect(sessions.info(s.id).running).toBe(false);
  });

  test("headless answers queries only without an interactive viewer", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    ptys[0]!.emit("\x1b[5n");
    await tick();
    expect(ptys[0]!.written.length).toBe(1);
    sessions.attach(s.id, new FakeSink(), "interactive");
    ptys[0]!.emit("\x1b[5n");
    await tick();
    expect(ptys[0]!.written.length).toBe(1);
  });

  test("close kills, closes sinks and removes", () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    const sink = new FakeSink();
    sessions.attach(s.id, sink, "interactive");
    sessions.close(s.id);
    expect(ptys[0]!.killed).toBe(true);
    expect(sink.closed).not.toBeNull();
    expect(sessions.list()).toEqual([]);
    sessions.close(s.id);
  });

  test("buffered output past 1 MiB detaches with 4001", async () => {
    const { sessions, ptys, make } = setup();
    const s = make();
    const sink = new FakeSink();
    sessions.attach(s.id, sink, "interactive");
    await tick();
    sink.buffered = 2 * 1024 * 1024;
    ptys[0]!.emit("x");
    await tick();
    expect(sink.closed).toEqual([4001, "backpressure"]);
    expect(sessions.info(s.id).viewers.interactive).toBe(false);
  });
});
