import { expect, test } from "bun:test";
import type { Readable, Writable } from "node:stream";
import { spawn } from "../src/index";

const node = process.execPath;

test("an extra pipe fd is readable through child.stdio", async () => {
  const child = spawn(node, ["-e", "require('fs').writeSync(3,'x')"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const stream = child.stdio[3] as Readable;
  const chunks: string[] = [];
  stream.setEncoding("utf8");
  stream.on("data", (c: string) => chunks.push(c));
  await new Promise<void>((resolve) => child.onExit(() => resolve()));
  await new Promise((r) => setTimeout(r, 50));
  expect(chunks.join("")).toBe("x");
});

test("the browser-side pair: a Writable the child reads and a Readable it writes", async () => {
  const child = spawn(node, ["-e", "const fs=require('fs');const b=Buffer.alloc(4);fs.readSync(3,b,0,4);fs.writeSync(4,b.toString().toUpperCase())"], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  (child.stdio[3] as Writable).write("ping");
  const out: string[] = [];
  (child.stdio[4] as Readable).setEncoding("utf8").on("data", (c: string) => out.push(c));
  await new Promise<void>((resolve) => child.onExit(() => resolve()));
  await new Promise((r) => setTimeout(r, 50));
  expect(out.join("")).toBe("PING");
});

test("ignored fd 0-2 give empty outputs and no-op write and endInput", async () => {
  const child = spawn(node, ["-e", "1"], { stdio: ["ignore", "ignore", "ignore"] });
  expect(child.stdio[0]).toBeNull();
  child.write("x");
  child.endInput();
  const seen: string[] = [];
  child.stdout.onData((t) => seen.push(t));
  for await (const _ of child.stderr) seen.push("x");
  await new Promise<void>((resolve) => child.onExit(() => resolve()));
  expect(seen).toEqual([]);
});
