import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineModule, INSTANCE_HEADER, type Link, type Listener } from "@kedalion/core";
import type { PlatformPort, ServeOptions, StorePort } from "@kedalion/core/ports";
import { compose } from "../server/compose";
import { createPlatformPort } from "../server/platform-port";
import { createAppServer } from "../server/server";
import type { App, AppOptions, AppServer } from "../server/types";

let home: string;
const open: Array<() => void> = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kd-server-"));
});
afterEach(() => {
  for (const close of open.splice(0)) {
    try {
      close();
    } catch {}
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const echoDef = {
  id: "test.echo",
  path: "/api/test.echo",
  input: { safeParse: (v: unknown) => ({ success: true, data: v }) },
  output: {},
  stream: undefined,
  bodyCap: 1000,
  unauthenticated: undefined,
};

const testModule = defineModule({
  id: "srvtest",
  routes: [{ def: echoDef as never, handler: (i: unknown) => i }],
});

function make(extra: Partial<AppOptions> = {}): App {
  return compose({
    home,
    flags: { port: 0 },
    root: home,
    store: {} as StorePort,
    modules: [testModule],
    exit() {},
    ...extra,
  });
}

async function start(extra: Partial<AppOptions> = {}): Promise<{ app: App; server: AppServer; listener: Listener; base: string }> {
  const app = make(extra);
  const server = createAppServer(app);
  const listener = await server.listen();
  open.push(() => listener.close());
  return { app, server, listener, base: `http://127.0.0.1:${listener.port}` };
}

interface Client {
  ws: WebSocket;
  frames: any[];
  waitFor(pred: (f: any) => boolean): Promise<any>;
  send(frame: unknown): void;
}

async function connect(base: string, app: App): Promise<Client> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/api/socket?t=${app.auth.issueTicket()}`);
  const frames: any[] = [];
  const waiters: Array<{ pred: (f: any) => boolean; resolve(f: any): void }> = [];
  ws.onmessage = (e) => {
    const f = JSON.parse(String(e.data));
    frames.push(f);
    for (const w of [...waiters]) {
      if (w.pred(f)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(f);
      }
    }
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("socket error"));
  });
  open.push(() => ws.close());
  return {
    ws,
    frames,
    send: (f) => ws.send(JSON.stringify(f)),
    waitFor(pred) {
      const hit = frames.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve) => waiters.push({ pred, resolve }));
    },
  };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
};

describe("http", () => {
  test("503 until ready, then the static fallback", async () => {
    const { app, base } = await start();
    const early = await fetch(`${base}/`);
    expect(early.status).toBe(503);
    app.state.ready = true;
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("UI not found. Run the web build first.");
  });

  test("serves index.html with the csp and theme, and assets as immutable", async () => {
    const dist = join(home, "app", "web", "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html><head></head><body>hi</body></html>");
    writeFileSync(join(dist, "assets", "a.js"), "export {}");
    const { app, base, listener } = await start();
    app.state.ready = true;
    const index = await fetch(`${base}/some/route`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-security-policy")).toContain(`ws://127.0.0.1:${listener.port}`);
    const text = await index.text();
    expect(text).toContain('data-theme="auto"');
    expect(text).toContain('data-rail="mini"');
    expect(text).not.toContain("data-density");
    const asset = await fetch(`${base}/assets/a.js`);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect((await fetch(`${base}/..%2fsecret`)).status).toBe(404);
    expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(404);
  });

  test("token and Origin refusals", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    const url = `${base}/api/test.echo`;
    const none = await fetch(url, { method: "POST", body: "{}" });
    expect(none.status).toBe(401);
    expect(((await none.json()) as { code: string }).code).toBe("invalidToken");
    const foreign = await fetch(url, {
      method: "POST",
      body: "{}",
      headers: { origin: "http://evil.example", "x-kedalion-token": app.auth.token },
    });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { code: string }).code).toBe("badOrigin");
    const ok = await fetch(url, { method: "POST", body: '{"n":1}', headers: { "x-kedalion-token": app.auth.token } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ n: 1 });
  });

  test("a launch code is traded for the token once", async () => {
    const { app, server, base } = await start();
    app.state.ready = true;
    const code = new URL(server.launchUrl()).searchParams.get("c");
    const first = await fetch(`${base}/api/session`, { method: "POST", body: JSON.stringify({ code }) });
    expect(((await first.json()) as { token: string }).token).toBe(app.auth.token);
    const second = await fetch(`${base}/api/session`, { method: "POST", body: JSON.stringify({ code }) });
    expect(second.status).toBe(401);
    expect(server.launchUrl("agents")).toContain("#/popout/agents");
  });

  test("the instance hand-off answers before ready and calls openLink", async () => {
    const { app, base } = await start();
    const links: Array<Link | undefined> = [];
    app.host.openLink = (link) => void links.push(link);
    const wrong = await fetch(`${base}/api/instance/open`, { method: "POST", body: "{}", headers: { [INSTANCE_HEADER]: "nope" } });
    expect(wrong.status).toBe(403);
    const ok = await fetch(`${base}/api/instance/open`, { method: "POST", body: "{}", headers: { [INSTANCE_HEADER]: app.instance.secret } });
    expect(ok.status).toBe(200);
    expect(links).toEqual([undefined]);
  });

  test("the upload and raw routes need the token", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    expect((await fetch(`${base}/api/fs/raw?root=r&path=a`)).status).toBe(401);
    expect((await fetch(`${base}/api/fs/upload?root=r&path=a`, { method: "POST", body: "x" })).status).toBe(401);
  });

  test("an unticketed socket is refused", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    const res = await fetch(`${base}/api/socket?t=bad`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("invalidTicket");
  });
});

describe("listen", () => {
  test("serve gets idleTimeout 0, then the port is set and published", async () => {
    let seen: (ServeOptions & { idleTimeout?: number }) | undefined;
    const real = createPlatformPort(home);
    const platform: PlatformPort = {
      ...real,
      serve(opts) {
        seen = opts;
        return { port: 4555, stop() {} };
      },
    };
    const app = make({ platform });
    const published: number[] = [];
    app.instance.publish = (p) => void published.push(p);
    const listener = await createAppServer(app).listen();
    expect(seen?.idleTimeout).toBe(0);
    expect(listener.port).toBe(4555);
    expect(app.port()).toBe(4555);
    expect(published).toEqual([4555]);
  });

  test("a busy port rejects with EADDRINUSE and the port", async () => {
    const first = await start();
    const other = mkdtempSync(join(tmpdir(), "kd-server-b-"));
    try {
      const app = compose({
        home: other,
        flags: { port: Number(first.listener.port) },
        root: other,
        store: {} as StorePort,
        modules: [],
        exit() {},
      });
      const error = await createAppServer(app)
        .listen()
        .then(
          () => undefined,
          (e) => e as { code?: string; port?: number },
        );
      expect(error?.code).toBe("EADDRINUSE");
      expect(error?.port).toBe(Number(first.listener.port));
    } finally {
      rmSync(other, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe("control socket", () => {
  test("sub and publish", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    const c = await connect(base, app);
    c.send({ op: "sub", topic: "status" });
    c.send({ op: "sub", topic: "nope" });
    await c.waitFor((f) => f.topic === "nope" && f.error === "unknownTopic");
    app.bus.publish("status", { busy: true });
    const f = await c.waitFor((m) => m.topic === "status");
    expect(f.data).toEqual({ busy: true });
    expect(app.bus.subscriberCount("status")).toBe(1);
    c.ws.close();
    await until(() => app.bus.subscriberCount("status") === 0);
  });

  test("a confirm question reaches the page and is answered", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    const c = await connect(base, app);
    c.send({ op: "hello", page: "p1" });
    await until(() => app.host.pages?.().length === 1);
    const answer = app.confirm.ask({ title: "T", message: "M" });
    const q = await c.waitFor((f) => f.topic === "ui.confirm");
    expect(q.data).toMatchObject({ title: "T", message: "M" });
    expect(app.confirm.answer("p1", { id: q.data.id, ok: true })).toBe(true);
    expect(await answer).toEqual({ ok: true });
    c.ws.close();
    await until(() => app.host.pages?.().length === 0);
  });

  test("askPages collects replies and times out for a silent page", async () => {
    const { app, base } = await start();
    app.state.ready = true;
    expect((await app.host.askPages!("ui.flush", {}, 50)).size).toBe(0);
    const a = await connect(base, app);
    const b = await connect(base, app);
    a.send({ op: "hello", page: "a" });
    b.send({ op: "hello", page: "b", popout: "agents" });
    await until(() => app.host.pages?.().length === 2);
    expect(app.host.pages!().find((p) => p.page === "b")?.popout).toBe("agents");
    const pending = app.host.askPages!("ui.dirty", { x: 1 }, 300);
    const q = await a.waitFor((f) => f.topic === "ui.dirty");
    expect(q.data).toMatchObject({ x: 1 });
    a.send({ op: "reply", id: q.data.id, value: { unsaved: 2, untitled: 0 } });
    const answers = await pending;
    expect(answers.get("a")).toEqual({ unsaved: 2, untitled: 0 });
    expect(answers.has("b")).toBe(false);
  });
});
