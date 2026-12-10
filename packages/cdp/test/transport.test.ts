import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { pipeTransport } from "../src/transport";

const setup = () => {
  const write = new PassThrough();
  const read = new PassThrough();
  const transport = pipeTransport(write, read);
  const got: string[] = [];
  transport.onMessage((t) => got.push(t));
  return { write, read, transport, got };
};

test("send writes NUL-terminated text", () => {
  const { write, transport } = setup();
  transport.send('{"id":1}');
  expect(write.read().toString()).toBe('{"id":1}\0');
});

test("a message split over chunks is joined", () => {
  const { read, got } = setup();
  read.write('{"id":1,"res');
  expect(got).toEqual([]);
  read.write('ult":{}}\0');
  expect(got).toEqual(['{"id":1,"result":{}}']);
});

test("two messages in one chunk, and a trailing partial one", () => {
  const { read, got } = setup();
  read.write('{"a":1}\0{"b":2}\0{"c"');
  expect(got).toEqual(['{"a":1}', '{"b":2}']);
  read.write(":3}\0");
  expect(got).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("a multi-byte character split between chunks survives", () => {
  const { read, got } = setup();
  const bytes = Buffer.from('{"t":"olá"}\0');
  read.write(bytes.subarray(0, 9));
  read.write(bytes.subarray(9));
  expect(got).toEqual(['{"t":"olá"}']);
});

test("onClose fires when the read side ends, also for a late listener", async () => {
  const { read, transport } = setup();
  let n = 0;
  transport.onClose(() => n++);
  read.end();
  await new Promise((r) => setTimeout(r, 10));
  expect(n).toBe(1);
  transport.onClose(() => n++);
  expect(n).toBe(2);
});
