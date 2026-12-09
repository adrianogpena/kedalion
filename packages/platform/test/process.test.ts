import { expect, test } from "bun:test";
import { findProcessesByCommandLine, killTree, killTreeSync, processAlive, processStartTime, waitForUrl } from "../src/process";

const win = process.platform === "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(100);
  }
  return cond();
}

test("processAlive, processStartTime and findProcessesByCommandLine see a spawned child", async () => {
  const marker = `kd-marker-${Math.random().toString(36).slice(2)}`;
  const child = Bun.spawn(["bun", "-e", "setInterval(()=>{},1000)", marker], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
  try {
    expect(processAlive(child.pid)).toBe(true);
    expect(processStartTime(child.pid)).toBeTruthy();
    let hits = findProcessesByCommandLine(marker);
    await until(() => (hits = findProcessesByCommandLine(marker)).length > 0, 3000);
    expect(hits.map((h) => h.pid)).toContain(child.pid);
    expect(hits[0]!.startTime).toBeTruthy();
  } finally {
    killTreeSync(child.pid);
  }
  await until(() => !processAlive(child.pid));
  expect(processAlive(child.pid)).toBe(false);
  expect(findProcessesByCommandLine(marker).length).toBe(0);
});

test.skipIf(!win)("killTree removes the whole tree (cmd and its ping child)", async () => {
  const marker = `kd-ping-${Math.random().toString(36).slice(2)}`;
  const child = Bun.spawn(["cmd.exe", "/c", `title ${marker} & ping -t -w 31337 127.0.0.1 > nul`], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
  const cmdline = () => findProcessesByCommandLine(marker);
  await until(() => cmdline().length > 0, 3000);
  const ping = () => findProcessesByCommandLine("-w 31337").filter((p) => p.pid !== child.pid);
  await until(() => ping().length > 0, 3000);
  const pingPids = ping().map((p) => p.pid);
  expect(pingPids.length).toBeGreaterThan(0);
  killTree(child.pid);
  expect(await until(() => !processAlive(child.pid))).toBe(true);
  expect(await until(() => pingPids.every((pid) => !processAlive(pid)))).toBe(true);
}, 30000);

test("waitForUrl resolves on any answer and false on timeout", async () => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("x", { status: 404 }) });
  try {
    expect(await waitForUrl(`http://127.0.0.1:${server.port}/`, 2000)).toBe(true);
  } finally {
    server.stop(true);
  }
  expect(await waitForUrl("http://127.0.0.1:1/", 500)).toBe(false);
});
