import { describe, expect, test } from "bun:test";
import type { Pty } from "@kedalion/platform/pty";
import { createSessions } from "../src/sessions";
import { sessionRoutes, resolveTerminalPath, terminalHolder } from "../src/routes";
import { bind, createTerminalSocket, type SocketLike } from "../src/socket";

class FakePty implements Pty {
  pid = 1;
  write() {}
  resize() {}
  kill() {}
  onData() {
    return () => {};
  }
  onExit() {
    return () => {};
  }
}

class FakeWs implements SocketLike {
  sent: Array<string | Uint8Array> = [];
  closed: [number | undefined, string | undefined] | null = null;
  buffered = 0;
  constructor(public data: unknown) {}
  send(d: string | Uint8Array) {
    this.sent.push(d);
    return 1;
  }
  close(code?: number, reason?: string) {
    this.closed = [code, reason];
  }
  getBufferedAmount() {
    return this.buffered;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 20));

function setup() {
  const sessions = createSessions({ spawn: () => new FakePty(), scrollback: () => 100 });
  let n = 0;
  const tickets = { issue: () => `tk${++n}` };
  terminalHolder.set({ sessions, tickets });
  const socket = createTerminalSocket({ sessions, tickets });
  const s = sessions.create({ argv: ["sh"], cwd: process.cwd(), env: {}, cols: 80, rows: 24, label: "t" });
  return { sessions, socket, s };
}

const route = (id: string) => sessionRoutes.find((r) => r.def.id === id)!;

describe("socket", () => {
  test("upgrade needs a bound ticket, which is single use", () => {
    const { socket, s } = setup();
    const server = { upgrade: (_r: Request, o: { data: unknown }) => (o.data as { session: string }).session === s.id };
    const req = (t: string) => new Request(`http://x/api/terminal/socket?t=${t}`);
    expect(socket.upgrade(req("none"), server)?.status).toBe(401);
    bind("good", { session: s.id, view: "interactive" });
    expect(socket.upgrade(req("good"), server)).toBeUndefined();
    expect(socket.upgrade(req("good"), server)?.status).toBe(401);
  });

  test("attach sends hello then replay; unknown session closes 1008", async () => {
    const { socket, s } = setup();
    const ws = new FakeWs({ session: s.id, view: "interactive" });
    socket.handler.open(ws);
    await tick();
    expect(JSON.parse(ws.sent[0] as string).type).toBe("hello");
    expect(ws.sent[1]).toBeInstanceOf(Uint8Array);
    const bad = new FakeWs({ session: "missing", view: "preview" });
    socket.handler.open(bad);
    expect(bad.closed).toEqual([1008, "noSession"]);
  });

  test("close control from the interactive socket closes the session; socket close detaches", async () => {
    const { socket, sessions, s } = setup();
    const ws = new FakeWs({ session: s.id, view: "interactive" });
    socket.handler.open(ws);
    await tick();
    socket.handler.message(ws, "not json");
    socket.handler.message(ws, '{"type":"resize","cols":100,"rows":30}');
    expect(sessions.info(s.id).cols).toBe(100);
    socket.handler.close(ws);
    expect(sessions.info(s.id).viewers.interactive).toBe(false);
    const ws2 = new FakeWs({ session: s.id, view: "interactive" });
    socket.handler.open(ws2);
    socket.handler.message(ws2, '{"type":"close"}');
    expect(sessions.list()).toEqual([]);
  });
});

describe("routes", () => {
  test("attach issues a ticket for a known session, 404 for unknown", () => {
    const { s } = setup();
    const r = route("terminal.attach").handler({ session: s.id, view: "preview" }, {} as never) as { ticket: string };
    expect(r.ticket).toMatch(/^tk/);
    expect(() => route("terminal.attach").handler({ session: "nope" }, {} as never)).toThrow("No such terminal session");
  });

  test("close, label, sessions", () => {
    const { sessions, s } = setup();
    expect(route("terminal.label").handler({ session: s.id, label: "new" }, {} as never)).toEqual({ ok: true });
    expect((route("terminal.sessions").handler({}, {} as never) as { label: string }[])[0]!.label).toBe("new");
    expect(route("terminal.close").handler({ session: "unknown" }, {} as never)).toEqual({ ok: true });
    route("terminal.close").handler({ session: s.id }, {} as never);
    expect(sessions.list()).toEqual([]);
  });

  test("resolvePaths", () => {
    const { s } = setup();
    const out = route("terminal.resolvePaths").handler({ session: s.id, paths: ["", "a\0b", "x".repeat(1025), ".", "package.json", "nothing-here"] }, {} as never) as (string | null)[];
    expect(out.slice(0, 3)).toEqual([null, null, null]);
    expect(out[3]!.endsWith("/")).toBe(true);
    expect(out[4]!.endsWith("package.json")).toBe(true);
    expect(out[5]).toBeNull();
  });

  test("resolveTerminalPath: home, msys, relative, folder slash", () => {
    const kind = (p: string) => (p === "C:/x" ? ("dir" as const) : p.endsWith("f.ts") ? ("file" as const) : null);
    expect(resolveTerminalPath("/c/x", "C:/w", "win32", kind)).toBe("C:/x/");
    expect(resolveTerminalPath("~/f.ts", "/w", "linux", kind, "/home/u")).toBe("/home/u/f.ts");
    expect(resolveTerminalPath("f.ts", process.cwd(), "linux", kind)?.endsWith("f.ts")).toBe(true);
  });
});
