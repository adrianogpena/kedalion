import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createFakeShellHost } from "@kedalion/platform/shell-host-fake";
import { buildWeb } from "../../packages/build/src/web";
import { appModules } from "../server/compose";
import { createPlatformPort } from "../server/platform-port";
import { run, type RunResult } from "../server/run";
import type { App } from "../server/types";
import { root, tempHome } from "./integration/harness";

setDefaultTimeout(120_000);

let home: { home: string; remove(): void };
let app: App;
let result: RunResult;
let base: string;
let code: string;

beforeAll(async () => {
  const built = await buildWeb(root);
  expect(built.ok).toBe(true);
  home = tempHome();
  const lines: string[] = [];
  result = await run(
    {
      home: home.home,
      flags: { port: 0, noOpen: true },
      root,
      modules: appModules(),
      platform: { ...createPlatformPort(home.home), showError() {} },
      desktop: { openExternal() {}, toast() {} },
      exit() {},
      print: (m) => void lines.push(m),
    },
    createFakeShellHost(),
    { onApp: (a) => void (app = a) },
  );
  const printed = lines.find((l) => l.includes("?c="));
  expect(printed).toBeDefined();
  const url = new URL(/https?:\/\/\S+/.exec(printed!)![0]);
  base = url.origin;
  code = url.searchParams.get("c") ?? "";
});

afterAll(async () => {
  await app.quitModules();
  if (result.boot.status === "started") result.boot.listener.close();
  home.remove();
});

async function sessionToken(): Promise<string> {
  const res = await fetch(`${base}/api/session`, { method: "POST", body: JSON.stringify({ code }) });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

async function call(token: string, id: string, input: unknown = {}): Promise<any> {
  const res = await fetch(`${base}/api/${id}`, {
    method: "POST",
    headers: { "x-kedalion-token": token, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe("web app on the real server", () => {
  test("index and the main bundle are served", async () => {
    const index = await fetch(`${base}/`);
    expect(index.status).toBe(200);
    const html = await index.text();
    const src = /<script[^>]+src="([^"]+)"/.exec(html)?.[1];
    expect(src).toBeDefined();
    const bundle = await fetch(new URL(src!, `${base}/`));
    expect(bundle.status).toBe(200);
    const text = await bundle.text();
    expect(text.length).toBeGreaterThan(1000);
    expect(text).toContain("Resize the sessions sidebar");
    expect(text).not.toContain("Agents arrive in a later step.");
    expect(text).toContain("br-viewport-panel");
    expect(text).not.toContain("The Browser arrives in a later step.");
  });

  test("session exchange, config.schema, socket.ticket and a subscription", async () => {
    const token = await sessionToken();
    const schema = await call(token, "config.schema");
    expect(Array.isArray(schema.groups)).toBe(true);
    expect(schema.groups.length).toBeGreaterThan(0);

    const { ticket } = await call(token, "socket.ticket");
    expect(typeof ticket).toBe("string");

    const ws = new WebSocket(`${base.replace("http", "ws")}/api/socket?t=${ticket}`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("socket error"));
      });
      ws.send(JSON.stringify({ op: "hello", page: "web-test" }));
      ws.send(JSON.stringify({ op: "sub", topic: "config" }));
      const deadline = Date.now() + 5000;
      while (app.bus.subscriberCount("config") === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(app.bus.subscriberCount("config")).toBe(1);
    } finally {
      ws.close();
    }
  });
});
