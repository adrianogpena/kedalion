import { describe, expect, test } from "bun:test";
import { processAlive } from "@kedalion/platform/process";
import { run, spawn } from "../src/index";

const node = process.execPath;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const treeScript = `
const { spawn } = require("node:child_process");
const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
console.log("GC:" + c.pid);
setInterval(() => {}, 1000);
`;

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (!processAlive(pid)) return true;
    await sleep(100);
  }
  return false;
}

describe("run", () => {
  test("collects output and exit code", async () => {
    const r = await run(node, ["-e", "console.log('hi'); console.error('er'); process.exit(3)"]);
    expect(r).toMatchObject({ code: 3, timedOut: false, capped: false, aborted: false });
    expect(r.stderr.trim()).toBe("er");
  });

  test("argv arrives verbatim without a shell", async () => {
    const args = ["a&b", "c|d", "%PATH%", 'q"uote', "x y"];
    const r = await run(node, ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", ...args]);
    expect(JSON.parse(r.stdout)).toEqual(args);
  });

  test("refuses batch files", async () => {
    await expect(run("x.cmd", [])).rejects.toMatchObject({ code: "shellNotAllowed", kind: "invalid" });
    expect(() => spawn("X.BAT")).toThrow("Batch files are not run.");
  });

  test("passes input", async () => {
    const r = await run(node, ["-e", "process.stdin.pipe(process.stdout)"], { input: "abc" });
    expect(r.stdout).toBe("abc");
  });

  test("timeout kills the tree", async () => {
    const r = await run(node, ["-e", treeScript], { timeout: 2500 });
    expect(r.timedOut).toBe(true);
    const pid = Number(/GC:(\d+)/.exec(r.stdout)?.[1]);
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid)).toBe(true);
  });

  test("output cap stops at the cap", async () => {
    const r = await run(node, ["-e", "const b='x'.repeat(10000); setInterval(() => process.stdout.write(b), 1)"], { cap: 50_000 });
    expect(r.capped).toBe(true);
    expect(r.stdout.length).toBe(50_000);
  });

  test("abort signal kills", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const r = await run(node, ["-e", "setInterval(() => {}, 1000)"], { signal: ac.signal });
    expect(r.aborted).toBe(true);
    expect(r.timedOut).toBe(false);
    expect((await run(node, ["-e", "0"], { signal: ac.signal })).aborted).toBe(true);
  });

  test("a missing program rejects", async () => {
    await expect(run("kedalion-no-such-program", [])).rejects.toThrow();
  });
});

describe("spawn", () => {
  test("streams output, exit fires once and replays", async () => {
    const child = spawn(node, ["-e", "console.log('one'); process.exit(4)"]);
    let text = "";
    child.stdout.onData((t) => (text += t));
    let calls = 0;
    const code = await new Promise<number | null>((resolve) =>
      child.onExit((c) => {
        calls++;
        resolve(c);
      }),
    );
    expect(code).toBe(4);
    await sleep(50);
    expect(text.trim()).toBe("one");
    const late: (number | null)[] = [];
    child.onExit((c) => late.push(c));
    expect(late).toEqual([4]);
    expect(calls).toBe(1);
  });

  test("stdout is async iterable", async () => {
    const child = spawn(node, ["-e", "console.log('a'); console.log('b')"]);
    let text = "";
    for await (const chunk of child.stdout) text += chunk;
    expect(text.replace(/\r/g, "")).toBe("a\nb\n");
  });

  test("a missing program reports through the exit event", async () => {
    const child = spawn("kedalion-no-such-program");
    const code = await new Promise<number | null>((resolve) => child.onExit(resolve));
    expect(code).toBeNull();
    expect(child.error).toBeDefined();
    await child.kill();
  });

  test("kill takes the whole tree", async () => {
    const child = spawn(node, ["-e", treeScript], { processGroup: true });
    let text = "";
    child.stdout.onData((t) => (text += t));
    for (let i = 0; i < 50 && !text.includes("GC:"); i++) await sleep(100);
    const pid = Number(/GC:(\d+)/.exec(text)?.[1]);
    expect(pid).toBeGreaterThan(0);
    await child.kill();
    expect(await gone(pid)).toBe(true);
    expect(child.pid !== undefined && processAlive(child.pid)).toBe(false);
  });

  test("killSync takes the tree", async () => {
    const child = spawn(node, ["-e", treeScript], { processGroup: true });
    let text = "";
    child.stdout.onData((t) => (text += t));
    for (let i = 0; i < 50 && !text.includes("GC:"); i++) await sleep(100);
    const pid = Number(/GC:(\d+)/.exec(text)?.[1]);
    child.killSync();
    expect(await gone(pid)).toBe(true);
  });
});
