import { describe, expect, test } from "bun:test";
import {
  decodeClientMessage,
  decodeServerMessage,
  encodeControl,
  isShellId,
  MAX_TITLE,
  type ServerControl,
} from "../src/terminal-protocol";

describe("decodeClientMessage", () => {
  test("binary frames are input", () => {
    const bytes = new Uint8Array([104, 105]);
    expect(decodeClientMessage(bytes)).toEqual({ kind: "input", data: bytes });
    expect(decodeClientMessage(bytes.buffer)).toEqual({ kind: "input", data: bytes });
  });

  test("valid controls decode", () => {
    expect(decodeClientMessage('{"type":"resize","cols":120,"rows":30}')).toEqual({
      kind: "control",
      msg: { type: "resize", cols: 120, rows: 30 },
    });
    expect(decodeClientMessage('{"type":"close"}')).toEqual({ kind: "control", msg: { type: "close" } });
    expect(decodeClientMessage('{"type":"clear"}')).toEqual({ kind: "control", msg: { type: "clear" } });
    expect(decodeClientMessage('{"type":"visible","visible":true}')).toEqual({
      kind: "control",
      msg: { type: "visible", visible: true },
    });
  });

  test.each([
    '{"type":"resize","cols":0,"rows":30}',
    '{"type":"resize","cols":1001,"rows":30}',
    '{"type":"resize","cols":1.5,"rows":30}',
    '{"type":"resize","cols":80}',
    '{"type":"visible","visible":"yes"}',
    '{"type":"exit","code":0}',
    "[1]",
    "null",
    "not json",
    "",
  ])("rejects %s", (text) => {
    expect(decodeClientMessage(text)).toBeNull();
  });

  test("rejects oversized text", () => {
    expect(decodeClientMessage(JSON.stringify({ type: "close", pad: "x".repeat(70 * 1024) }))).toBeNull();
  });
});

describe("decodeServerMessage", () => {
  test("round-trips", () => {
    const msgs: ServerControl[] = [
      { type: "hello", session: "abc", cols: 80, rows: 24 },
      { type: "exit", code: 3 },
      { type: "exit", code: null },
      { type: "title", title: "hi" },
    ];
    for (const msg of msgs) expect(decodeServerMessage(encodeControl(msg))).toEqual({ kind: "control", msg });
  });

  test("binary frames are output and long titles are cut", () => {
    const bytes = new Uint8Array([1, 2]);
    expect(decodeServerMessage(bytes)).toEqual({ kind: "output", data: bytes });
    const d = decodeServerMessage(encodeControl({ type: "title", title: "x".repeat(1000) }));
    expect(d?.kind === "control" && d.msg.type === "title" && d.msg.title.length).toBe(MAX_TITLE);
  });

  test("unknown and malformed are null", () => {
    expect(decodeServerMessage('{"type":"nope"}')).toBeNull();
    expect(decodeServerMessage('{"type":"hello","session":"a","cols":0,"rows":1}')).toBeNull();
  });
});

test("isShellId", () => {
  expect(isShellId("bash")).toBe(true);
  expect(isShellId("nope")).toBe(false);
});
