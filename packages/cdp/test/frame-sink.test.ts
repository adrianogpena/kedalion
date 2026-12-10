import { expect, test } from "bun:test";
import { createFrameSink, HIGH_BUFFER } from "../src/frame-sink";

const meta = { offsetTop: 0, pageScaleFactor: 1, deviceWidth: 1, deviceHeight: 1, scrollOffsetX: 0, scrollOffsetY: 0 };
const b64 = (s: string) => Buffer.from(s).toString("base64");

const setup = () => {
  const sent: { data: Uint8Array; seq: number }[] = [];
  const state = { buffered: 0 };
  const sink = createFrameSink((data, seq) => sent.push({ data, seq }), () => state.buffered);
  return { sent, state, sink };
};

test("frames go out as u32 big-endian sequence plus JPEG bytes", () => {
  const { sent, sink } = setup();
  sink.push(b64("abc"), meta);
  sink.push(b64("de"), meta);
  expect(sent.map((s) => s.seq)).toEqual([1, 2]);
  expect([...sent[0]!.data]).toEqual([0, 0, 0, 1, 97, 98, 99]);
  expect(new DataView(sent[1]!.data.buffer).getUint32(0, false)).toBe(2);
  expect(Buffer.from(sent[1]!.data.subarray(4)).toString()).toBe("de");
});

test("while the buffer is high only the newest frame is kept and the rest are dropped", () => {
  const { sent, state, sink } = setup();
  state.buffered = HIGH_BUFFER;
  sink.push(b64("1"), meta);
  sink.push(b64("2"), meta);
  sink.push(b64("3"), meta);
  expect(sent).toHaveLength(0);
  sink.flush();
  expect(sent).toHaveLength(0);
  state.buffered = 0;
  sink.flush();
  expect(sent).toHaveLength(1);
  expect(Buffer.from(sent[0]!.data.subarray(4)).toString()).toBe("3");
  sink.flush();
  expect(sent).toHaveLength(1);
});

test("a fresh frame replaces the pending one once the buffer drains", () => {
  const { sent, state, sink } = setup();
  state.buffered = HIGH_BUFFER;
  sink.push(b64("old"), meta);
  state.buffered = 0;
  sink.push(b64("new"), meta);
  sink.flush();
  expect(sent.map((s) => Buffer.from(s.data.subarray(4)).toString())).toEqual(["new"]);
});

test("quality starts at 80, drops by 10 to 30 under a high buffer and restores when it drains", () => {
  const { state, sink } = setup();
  expect(sink.quality()).toBe(80);
  state.buffered = HIGH_BUFFER * 2;
  for (let i = 0; i < 3; i++) sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(50);
  for (let i = 0; i < 10; i++) sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(30);
  state.buffered = 0;
  sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(40);
  for (let i = 0; i < 10; i++) sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(80);
});

test("quality stays while the buffer is between half and full", () => {
  const { state, sink } = setup();
  state.buffered = HIGH_BUFFER;
  sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(70);
  state.buffered = HIGH_BUFFER - 1;
  sink.push(b64("x"), meta);
  expect(sink.quality()).toBe(70);
});
