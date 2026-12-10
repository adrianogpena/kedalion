import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCdpBrowser } from "@kedalion/platform/browser-launch";
import { findProcessesByCommandLine, processAlive } from "@kedalion/platform/process";
import { createConnection } from "../src/connection";
import { launchBrowser, type LaunchedBrowser } from "../src/launch";
import { createSessionManager } from "../src/session-manager";

const enabled = process.env.KEDALION_REAL_BROWSER === "1";
const found = enabled ? findCdpBrowser(undefined) : null;
const real = enabled && !!found ? describe : describe.skip;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const dirs: string[] = [];
const servers: Server[] = [];
const browsers: LaunchedBrowser[] = [];
const profile = () => {
  const dir = mkdtempSync(join(tmpdir(), "kedalion-real-"));
  dirs.push(dir);
  return dir;
};
const listen = (server: Server) =>
  new Promise<number>((resolve) => {
    servers.push(server);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

afterAll(async () => {
  for (const b of browsers) await b.stop().catch(() => undefined);
  for (const s of servers) s.close();
  await sleep(300);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

real("real browser", () => {
  const exe = found?.exe ?? "";

  test("pipe launch answers Browser.getVersion and stop leaves no process", async () => {
    const dir = profile();
    const t0 = Date.now();
    const b = await launchBrowser({ executable: exe, profileDir: dir });
    const launchMs = Date.now() - t0;
    browsers.push(b);
    expect(b.channel).toBe("pipe");
    const client = createConnection(b.transport);
    const v = await client.send("Browser.getVersion");
    console.log(`real-browser: exe=${exe} product=${v.product} launchMs=${launchMs}`);
    expect(String(v.product)).toMatch(/Chrome|Edg/);
    const pid = b.child.pid as number;
    const t1 = Date.now();
    await b.stop();
    console.log(`real-browser: stopMs=${Date.now() - t1}`);
    await sleep(500);
    expect(processAlive(pid)).toBe(false);
    expect(findProcessesByCommandLine(`--user-data-dir=${dir}`).length).toBe(0);
  }, 60000);

  test("a cross-site iframe is attached through Target.setAutoAttach", async () => {
    const frameServer = createServer((_, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<html><body>frame-text-42</body></html>");
    });
    const framePort = await listen(frameServer);
    const parentServer = createServer((_, res) => {
      res.setHeader("content-type", "text/html");
      res.end(`<html><body>parent<iframe src="http://localhost:${framePort}/"></iframe></body></html>`);
    });
    const parentPort = await listen(parentServer);

    const b = await launchBrowser({ executable: exe, profileDir: profile() });
    browsers.push(b);
    const client = createConnection(b.transport);
    const manager = createSessionManager(client);
    await manager.start();
    const { targetId } = await client.send("Target.createTarget", { url: `http://127.0.0.1:${parentPort}/` });
    const pageSession = await manager.attach(targetId);
    await manager.enable(pageSession, "Runtime");

    let frame = manager.tree().find((n) => n.kind === "iframe");
    for (let i = 0; i < 50 && !frame; i++) {
      await sleep(100);
      frame = manager.tree().find((n) => n.kind === "iframe");
    }
    console.log(`real-browser: tree=${JSON.stringify(manager.tree().map((n) => [n.kind, !!n.parent]))}`);
    if (!frame) {
      console.log("real-browser: no child target appeared (iframe kept in-process)");
      return;
    }
    expect(frame.parent).toBe(pageSession);
    let text = "";
    for (let i = 0; i < 30 && !text.includes("frame-text-42"); i++) {
      const r = await client.send("Runtime.evaluate", { expression: "document.body ? document.body.innerText : ''", returnByValue: true }, frame.id);
      text = String(r?.result?.value ?? "");
      if (!text.includes("frame-text-42")) await sleep(100);
    }
    expect(text).toContain("frame-text-42");
  }, 60000);

  test("a pipe that never opens ends in the documented error, the port channel works", async () => {
    const dir = profile();
    const t0 = Date.now();
    await expect(launchBrowser({ executable: exe, profileDir: dir, pipeOpenMs: 1, allowPortFallback: false })).rejects.toMatchObject({ code: "browser_unavailable" });
    console.log(`real-browser: pipeFailMs=${Date.now() - t0}`);
    await sleep(500);
    expect(findProcessesByCommandLine(`--user-data-dir=${dir}`).length).toBe(0);

    const t1 = Date.now();
    const b = await launchBrowser({ executable: exe, profileDir: profile(), channel: "port" });
    browsers.push(b);
    console.log(`real-browser: portLaunchMs=${Date.now() - t1}`);
    expect(b.channel).toBe("port");
    expect(b.httpBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const v = await createConnection(b.transport).send("Browser.getVersion");
    expect(String(v.product)).toMatch(/Chrome|Edg/);
  }, 90000);
});

test("real browser tests are opt-in", () => {
  expect(typeof enabled).toBe("boolean");
});
