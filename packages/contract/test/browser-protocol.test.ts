import { describe, expect, test } from "bun:test";
import { decodeFrame, parseClientMsg, parseServerMsg } from "../src/browser-protocol";

describe("parseClientMsg", () => {
  test("valid messages parse", () => {
    expect(parseClientMsg('{"type":"visible","visible":true}')).toEqual({ type: "visible", visible: true });
    expect(parseClientMsg('{"type":"viewport","w":800,"h":600,"dpr":2}')).toEqual({ type: "viewport", w: 800, h: 600, dpr: 2 });
    expect(parseClientMsg('{"type":"activate","tab":"t1"}')).toEqual({ type: "activate", tab: "t1" });
    expect(parseClientMsg('{"type":"selectChoice","id":"1","value":"a"}')).toEqual({ type: "selectChoice", id: "1", value: "a" });
    expect(parseClientMsg('{"type":"dialogAnswer","tab":"t1","accept":true,"text":"x"}')).toEqual({ type: "dialogAnswer", tab: "t1", accept: true, text: "x" });
    expect(parseClientMsg('{"type":"panes","console":true}')).toEqual({ type: "panes", console: true });
  });

  test("input events parse", () => {
    const mouse = '{"type":"input","event":{"type":"mouse","action":"down","x":1,"y":2,"button":"left","clickCount":2,"modifiers":{"ctrl":true}}}';
    expect(parseClientMsg(mouse)).toEqual({
      type: "input",
      event: { type: "mouse", action: "down", x: 1, y: 2, button: "left", clickCount: 2, modifiers: { ctrl: true } },
    });
    expect(parseClientMsg('{"type":"input","event":{"type":"wheel","x":1,"y":2,"deltaX":0,"deltaY":16}}')).not.toBeNull();
    expect(parseClientMsg('{"type":"input","event":{"type":"key","action":"down","key":"a","code":"KeyA","repeat":true}}')).not.toBeNull();
    expect(parseClientMsg('{"type":"input","event":{"type":"text","text":"hi"}}')).not.toBeNull();
  });

  test.each([
    "not json",
    "[1]",
    "null",
    '{"type":"unknown"}',
    '{"type":"viewport","w":0,"h":600,"dpr":1}',
    '{"type":"viewport","w":800,"h":600}',
    '{"type":"visible","visible":"yes"}',
    '{"type":"activate","tab":""}',
    '{"type":"input","event":{"type":"mouse","action":"hover","x":1,"y":2}}',
    '{"type":"input","event":{"type":"key","action":"down"}}',
    '{"type":"dialogAnswer","tab":"t1"}',
  ])("rejects %s", (raw) => {
    expect(parseClientMsg(raw)).toBeNull();
  });

  test("rejects an oversized message", () => {
    expect(parseClientMsg(JSON.stringify({ type: "selectChoice", id: "1", value: "x".repeat(70_000) }))).toBeNull();
  });
});

describe("parseServerMsg", () => {
  test("known messages parse, unknown ones do not", () => {
    expect(parseServerMsg('{"type":"clipboard","text":"a"}')).toEqual({ type: "clipboard", text: "a" });
    expect(parseServerMsg('{"type":"paused","tab":"t1","paused":true}')).toEqual({ type: "paused", tab: "t1", paused: true });
    expect(parseServerMsg('{"type":"download","path":"/d/a","state":"done"}')).not.toBeNull();
    expect(parseServerMsg('{"type":"frame"}')).toBeNull();
    expect(parseServerMsg("nope")).toBeNull();
  });
});

describe("decodeFrame", () => {
  test("splits the sequence and the JPEG", () => {
    const bytes = new Uint8Array([0, 0, 1, 2, 0xff, 0xd8, 9]);
    const f = decodeFrame(bytes)!;
    expect(f.seq).toBe(258);
    expect([...f.jpeg]).toEqual([0xff, 0xd8, 9]);
    expect(decodeFrame(bytes.buffer)!.seq).toBe(258);
  });

  test("a header without payload is not a frame", () => {
    expect(decodeFrame(new Uint8Array([0, 0, 0, 1]))).toBeNull();
  });
});
