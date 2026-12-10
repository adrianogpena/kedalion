import { describe, expect, test } from "bun:test";
import type { Child } from "@kedalion/proc";
import { createPodLogHub, parseTail, validateTarget, type LogMessage } from "../src/logs";
import { ProxyHttpError, createKubeProxy, kubePaths, parseProxyPort } from "../src/proxy";

interface Fake extends Child {
  out(text: string): void;
  err(text: string): void;
  exit(code: number): void;
  killed: boolean;
  argv: string[];
}

function fakeSpawn() {
  const children: Fake[] = [];
  const spawn = ((_cmd: string, argv: string[] = []) => {
    const outCbs: ((t: string) => void)[] = [];
    const errCbs: ((t: string) => void)[] = [];
    const exitCbs: ((c: number | null, s: null) => void)[] = [];
    const c = {
      argv,
      killed: false,
      error: undefined,
      pid: 1,
      stdout: { onData: (cb: (t: string) => void) => (outCbs.push(cb), () => void outCbs.splice(outCbs.indexOf(cb), 1)) },
      stderr: { onData: (cb: (t: string) => void) => (errCbs.push(cb), () => {}) },
      onExit: (cb: (c: number | null, s: null) => void) => (exitCbs.push(cb), () => {}),
      kill: async () => {
        c.killed = true;
      },
      out: (t: string) => outCbs.slice().forEach((cb) => cb(t)),
      err: (t: string) => errCbs.forEach((cb) => cb(t)),
      exit: (code: number) => exitCbs.forEach((cb) => cb(code, null)),
    } as unknown as Fake;
    children.push(c);
    return c;
  }) as never;
  return { spawn, children };
}

describe("proxy", () => {
  test("parses the port, shares one start and reads JSON", async () => {
    expect(parseProxyPort("Starting to serve on 127.0.0.1:5123\n")).toBe(5123);
    const { spawn, children } = fakeSpawn();
    const urls: string[] = [];
    const proxy = createKubeProxy({ spawn, fetch: async (url) => (urls.push(url), new Response('{"items":[]}')) });
    const reads = [proxy.get("c1", kubePaths.pods("ns")), proxy.get("c1", kubePaths.namespaces())];
    expect(children).toHaveLength(1);
    expect(children[0]!.argv).toContain("--address=127.0.0.1");
    expect(children[0]!.argv.some((a) => a.startsWith("--accept-paths="))).toBe(true);
    children[0]!.out("Starting to serve on 127.0.0.1:5123\n");
    expect(await Promise.all(reads)).toEqual([{ items: [] }, { items: [] }]);
    expect(urls).toEqual(["http://127.0.0.1:5123/api/v1/namespaces/ns/pods", "http://127.0.0.1:5123/api/v1/namespaces"]);
    proxy.stopAll();
    expect(children[0]!.killed).toBe(true);
    expect(proxy.has("c1")).toBe(false);
  });

  test("an API error is a real error, 3 exits in 60 s stop restarts until reset", async () => {
    const { spawn, children } = fakeSpawn();
    const proxy = createKubeProxy({ spawn, fetch: async () => new Response('{"reason":"Forbidden","message":"no"}', { status: 403 }) });
    const p = proxy.get("c1", kubePaths.pods("ns"));
    children[0]!.out("Starting to serve on 127.0.0.1:1\n");
    const err = (await p.catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(ProxyHttpError);
    expect(err.message).toBe("Error from server (Forbidden): no");
    children[0]!.exit(1);
    for (let i = 1; i < 3; i++) {
      const q = proxy.start("c1");
      q.catch(() => {});
      children[i]!.exit(1);
      await q.catch(() => {});
    }
    expect(children).toHaveLength(3);
    expect(() => proxy.start("c1")).toThrow("keeps exiting");
    proxy.reset("c1");
    void proxy.start("c1").catch(() => {});
    expect(children).toHaveLength(4);
    proxy.stopAll();
  });

  test("a start with no port in time fails", async () => {
    const { spawn, children } = fakeSpawn();
    const proxy = createKubeProxy({ spawn, startTimeoutMs: 10 });
    await expect(proxy.start("c1")).rejects.toThrow("did not start in time");
    expect(children[0]!.killed).toBe(true);
  });

  test("names are validated before they reach a path", () => {
    expect(() => kubePaths.pod("ns", "Bad/../x")).toThrow("Invalid pod name.");
  });
});

describe("logs", () => {
  test("validates the target and clamps the tail", () => {
    expect(validateTarget({ context: "c", namespace: "ns", pod: "p-1" })).toEqual({ context: "c", namespace: "ns", pod: "p-1" });
    expect(validateTarget({ context: "c", namespace: "ns", pod: "P_1" })).toBeNull();
    expect(parseTail(undefined)).toBe(500);
    expect(parseTail("99999")).toBe(5000);
    expect(parseTail(-3)).toBe(0);
  });

  test("shares one child, buffers for late listeners, ends with stderr", () => {
    const { spawn, children } = fakeSpawn();
    const hub = createPodLogHub({ spawn });
    const a: LogMessage[] = [];
    const target = { context: "c", namespace: "ns", pod: "p" };
    hub.subscribe(target, 100, (m) => a.push(m));
    expect(children[0]!.argv).toEqual(["--context", "c", "logs", "-f", "p", "-n", "ns", "--all-containers=true", "--tail=100"]);
    children[0]!.out("l1\nl2\npart");
    children[0]!.out("ial\n");
    expect(a).toEqual([{ status: "running" }, { lines: ["l1", "l2"] }, { lines: ["partial"] }]);
    const b: LogMessage[] = [];
    hub.subscribe(target, 2, (m) => b.push(m));
    expect(children).toHaveLength(1);
    expect(b).toEqual([{ lines: ["l2", "partial"] }, { status: "running" }]);
    expect(hub.active()).toBe(1);
    children[0]!.err("boom");
    children[0]!.exit(1);
    expect(a.at(-1)).toEqual({ status: "ended", error: "boom" });
    hub.stopAll();
  });

  test("the last unsubscribe stops the child after the grace period", async () => {
    const { spawn, children } = fakeSpawn();
    const hub = createPodLogHub({ spawn, graceMs: 5 });
    const off = hub.subscribe({ context: "c", namespace: "ns", pod: "p" }, 10, () => {});
    off();
    await new Promise((r) => setTimeout(r, 20));
    expect(children[0]!.killed).toBe(true);
    expect(hub.active()).toBe(0);
  });
});
