import { describe, expect, test } from "bun:test";
import type { Pty } from "@kedalion/platform/pty";
import { createSessions } from "../src/sessions";

class FakePty implements Pty {
  pid = 1;
  private exit: Array<(c: number | null) => void> = [];
  write() {}
  resize() {}
  kill() {}
  onData() {
    return () => {};
  }
  onExit(cb: (c: number | null) => void) {
    this.exit.push(cb);
    return () => {};
  }
  end(code: number | null) {
    for (const cb of this.exit) cb(code);
  }
}

const opts = { argv: ["x"], cwd: "/", env: {}, cols: 80, rows: 24, label: "t", launcher: "claude", meta: { agentSession: "s" } };

describe("Sessions.onExit", () => {
  test("fires once with the info and the code", () => {
    const pty = new FakePty();
    const sessions = createSessions({ spawn: () => pty, scrollback: () => 100 });
    const seen: Array<[string | undefined, unknown, number | null | undefined, number | null]> = [];
    sessions.onExit((info, code) => seen.push([info.launcher, info.meta, info.exited, code]));
    const info = sessions.create(opts);
    pty.end(3);
    pty.end(4);
    expect(seen).toEqual([["claude", { agentSession: "s" }, 3, 3]]);
    expect(info.id).toBeTruthy();
    sessions.closeAll();
  });

  test("a null code is passed through and unsubscribe stops the callback", () => {
    const pty = new FakePty();
    const sessions = createSessions({ spawn: () => pty, scrollback: () => 100 });
    const codes: Array<number | null> = [];
    const off = sessions.onExit((_i, c) => codes.push(c));
    const second: Array<number | null> = [];
    sessions.onExit((_i, c) => second.push(c));
    sessions.create(opts);
    off();
    pty.end(null);
    expect(codes).toEqual([]);
    expect(second).toEqual([null]);
    sessions.closeAll();
  });

  test("a throwing listener does not stop the others or the exit handling", () => {
    const pty = new FakePty();
    const sessions = createSessions({ spawn: () => pty, scrollback: () => 100 });
    const got: number[] = [];
    sessions.onExit(() => {
      throw new Error("x");
    });
    sessions.onExit((_i, c) => got.push(c ?? -1));
    const info = sessions.create(opts);
    pty.end(0);
    expect(got).toEqual([0]);
    expect(sessions.info(info.id).exited).toBe(0);
    sessions.closeAll();
  });
});
