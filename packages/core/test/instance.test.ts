import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/http";
import { createInstance, handOffHandler, INSTANCE_MSG, type InstanceOptions } from "../src/instance";
import type { Link } from "../src/link";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kedalion-inst-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const alive = new Set<number>();
const platform: InstanceOptions["platform"] = {
  json: {
    read: <T>(file: string, accept?: (v: unknown) => v is T) => {
      try {
        const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
        return accept && !accept(v) ? undefined : (v as T);
      } catch {
        return undefined;
      }
    },
    write: (file, value) => writeFileSync(file, JSON.stringify(value)),
  },
  processAlive: (pid) => alive.has(pid),
  fileperms: { restrict: () => {} },
};

function inst(pid: number, over: Partial<InstanceOptions> = {}) {
  alive.add(pid);
  const printed: string[] = [];
  const instance = createInstance({
    home,
    platform,
    pid,
    print: (m) => void printed.push(m),
    sleep: async () => {},
    onExit: () => {},
    ...over,
  });
  return { instance, printed };
}

function listening(instance: ReturnType<typeof createInstance>, port: number) {
  const opened: (Link | undefined)[] = [];
  const server = createServer({
    port: () => port,
    unauthenticated: { "/api/instance/open": handOffHandler(instance.secret, (l) => void opened.push(l)) },
  });
  instance.publish(port);
  const fetch = (url: string, init: RequestInit) => server.fetch(new Request(url, init)).then((r) => r!);
  return { opened, fetch, server };
}

test("two instances: the second hands off to the first", async () => {
  const a = inst(1001);
  expect(await a.instance.acquire()).toBe(true);
  const { opened, fetch } = listening(a.instance, 4400);
  const info = JSON.parse(readFileSync(join(home, "instance.json"), "utf8"));
  expect(info).toEqual({ pid: 1001, port: 4400, secret: a.instance.secret });
  expect(a.instance.secret).toMatch(/^[0-9a-f]{48}$/);

  const b = inst(1002, { fetch, uri: "kedalion://view?id=agents" });
  expect(await b.instance.acquire()).toBe(false);
  await b.instance.handOff();
  expect(b.printed).toEqual(["Kedalion is already running; focused the window."]);
  expect(b.instance.exitCode).toBe(0);
  expect(opened).toEqual([{ verb: "view", id: "agents" }]);

  const c = inst(1003, { fetch });
  expect(await c.instance.acquire()).toBe(false);
  await c.instance.handOff();
  expect(opened[1]).toBeUndefined();
  expect(opened.length).toBe(2);
});

test("a wrong secret is 403 Forbidden", async () => {
  const a = inst(1001);
  await a.instance.acquire();
  const { fetch } = listening(a.instance, 4401);
  const res = await fetch("http://127.0.0.1:4401/api/instance/open", { method: "POST", body: "{}", headers: { "x-kedalion-instance": "x".repeat(48) } });
  expect(res.status).toBe(403);
  const none = await fetch("http://127.0.0.1:4401/api/instance/open", { method: "POST", body: "{}" });
  expect(none.status).toBe(403);
});

test("--smoke takes the lock but never hands off", async () => {
  const a = inst(1001);
  await a.instance.acquire();
  const { fetch } = listening(a.instance, 4402);
  const s = inst(1002, { fetch, flags: { smoke: true } });
  expect(await s.instance.acquire()).toBe(false);
  expect(s.printed).toEqual([]);
});

test("release removes instance.json and the lock only when ours", async () => {
  const a = inst(1001);
  await a.instance.acquire();
  a.instance.publish(4403);
  writeFileSync(join(home, "instance.json"), JSON.stringify({ pid: 9999, port: 4404, secret: "s" }));
  a.instance.release();
  expect(existsSync(join(home, "instance.json"))).toBe(true);
  expect(existsSync(join(home, "instance.lock"))).toBe(false);

  const b = inst(1002);
  await b.instance.acquire();
  b.instance.publish(4405);
  b.instance.release();
  expect(existsSync(join(home, "instance.json"))).toBe(false);
});

test("a live launch without a server holds the lock; the waiter gives up after the wait", async () => {
  const a = inst(1001);
  await a.instance.acquire();
  const b = inst(1002, { waitMs: 1000, pollMs: 250 });
  expect(await b.instance.acquire()).toBe(false);
  await b.instance.handOff();
  expect(b.printed).toEqual([INSTANCE_MSG.notAnswering("Kedalion")]);
  expect(b.instance.exitCode).toBe(1);
  expect(readFileSync(join(home, "instance.lock"), "utf8")).toBe("1001");
});

test("lock staleness", async () => {
  const lock = join(home, "instance.lock");
  const dead = inst(2001);
  alive.delete(2001);
  writeFileSync(lock, "2001");
  expect(await dead.instance.acquire()).toBe(true);
  dead.instance.release();

  writeFileSync(lock, "3001");
  const ours = inst(3001);
  expect(await ours.instance.acquire()).toBe(true);
  ours.instance.release();

  alive.add(4001);
  writeFileSync(lock, "4001");
  const fresh = inst(4002);
  expect(await fresh.instance.acquire()).toBe(false);

  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  const reuse = inst(4003);
  expect(await reuse.instance.acquire()).toBe(true);
  reuse.instance.release();

  writeFileSync(lock, "4001");
  utimesSync(lock, old, old);
  writeFileSync(join(home, "instance.json"), JSON.stringify({ pid: 4001, port: 5000, secret: "s" }));
  const published = inst(4004);
  expect(await published.instance.acquire()).toBe(false);

  writeFileSync(lock, "garbage");
  const junk = inst(4005);
  expect(await junk.instance.acquire()).toBe(true);
});

test("--restore-wait polls the old pid, skips the hand-off, then takes the lock", async () => {
  alive.add(5001);
  let polls = 0;
  const b = inst(5002, {
    flags: { restoreWait: 5001, dev: true },
    sleep: async () => {
      if (++polls === 3) alive.delete(5001);
    },
    fetch: async () => {
      throw new Error("must not hand off");
    },
  });
  expect(await b.instance.acquire()).toBe(true);
  expect(polls).toBeGreaterThanOrEqual(3);
  expect(existsSync(join(home, "instance.lock"))).toBe(true);
});

test("--restore-wait with a pid still alive after the wait exits 1", async () => {
  alive.add(6001);
  const b = inst(6002, { flags: { restoreWait: 6001 }, waitMs: 1000, pollMs: 250 });
  expect(await b.instance.acquire()).toBe(false);
  await b.instance.handOff();
  expect(b.instance.exitCode).toBe(1);
  expect(existsSync(join(home, "instance.lock"))).toBe(false);
});

test("--dev has no single instance", async () => {
  const d = inst(7001, { flags: { dev: true } });
  expect(await d.instance.acquire()).toBe(true);
  d.instance.publish(4406);
  expect(existsSync(join(home, "instance.json"))).toBe(false);
  expect(existsSync(join(home, "instance.lock"))).toBe(false);
});

test("a stale instance.json (nothing answers) falls through to the lock", async () => {
  writeFileSync(join(home, "instance.json"), JSON.stringify({ pid: 8001, port: 4407, secret: "s" }));
  const b = inst(8002, {
    fetch: async () => {
      throw new Error("connection refused");
    },
  });
  expect(await b.instance.acquire()).toBe(true);
});
