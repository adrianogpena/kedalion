import { describe, expect, test } from "bun:test";
import { route, AppError } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";
import { createAuth, hostAllowed, matchKey, originAllowed, randomHex, safeEqual } from "../src/auth";
import { createServer, type RouteImpl, type ServerDeps } from "../src/http";

const PORT = 4321;
const base = `http://127.0.0.1:${PORT}`;

const echo = route({ id: "test.echo", input: z.object({ n: z.number() }), output: z.object({ n: z.number() }) });
const boom = route({ id: "test.boom", input: z.object({}), output: z.null() });
const appErr = route({ id: "test.appErr", input: z.object({}), output: z.null() });
const big = route({ id: "test.big", input: z.object({}).loose(), output: z.null(), bodyCap: 50 });
const lines = route({ id: "test.lines", input: z.object({ fail: z.boolean().optional() }), output: z.null(), stream: z.number() });

function make(over: Partial<ServerDeps> = {}) {
  const logged: string[] = [];
  const closed = { value: false };
  const routes: RouteImpl[] = [
    { def: echo, handler: (i: { n: number }) => ({ n: i.n }) },
    { def: boom, handler: () => { throw new Error("secret detail"); } },
    { def: appErr, handler: () => { throw new AppError("notfound", "gone", "It is gone."); } },
    { def: big, handler: () => null },
    {
      def: lines,
      handler: async function* (i: { fail?: boolean }, ctx) {
        try {
          yield 1;
          if (i.fail) throw new AppError("invalid", "nope", "Nope.");
          yield 2;
          if (!i.fail) await new Promise((_, rej) => ctx.signal.addEventListener("abort", () => rej(new Error("aborted"))));
        } finally {
          closed.value = true;
        }
      },
    },
  ];
  const server = createServer({
    port: () => PORT,
    routes,
    log: { error: (m) => void logged.push(m) },
    unauthenticated: { "/api/fs/view/*": () => new Response("view") },
    sockets: { "/api/term": () => new Response("upgraded") },
    ...over,
  });
  return { server, logged, closed };
}

const call = (server: ReturnType<typeof make>["server"], path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  server.fetch(new Request(`${base}${path}`, { ...init, headers: { host: `127.0.0.1:${PORT}`, ...init.headers } }));

const post = (server: ReturnType<typeof make>["server"], path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(server, path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "x-kedalion-token": server.auth.token, ...headers } });

describe("host, origin and token checks", () => {
  const hosts: [string | null, boolean][] = [
    ["localhost", true],
    ["localhost:27610", true],
    ["127.0.0.1:1", true],
    ["[::1]:9", true],
    ["[::1]", true],
    ["evil.com", false],
    ["localhost.evil.com", false],
    ["127.0.0.1.evil.com", false],
    [null, false],
  ];
  for (const [h, ok] of hosts) test(`host ${h}`, () => expect(hostAllowed(h)).toBe(ok));

  const origins: [string | null, boolean, Partial<Parameters<typeof originAllowed>[1]>][] = [
    [null, true, {}],
    ["http://127.0.0.1:4321", true, {}],
    ["http://localhost:4321", true, {}],
    ["http://[::1]:4321", true, {}],
    ["http://127.0.0.1:4322", false, {}],
    ["https://127.0.0.1:4321", false, {}],
    ["http://evil.com", false, {}],
    ["null", false, {}],
    ["null", true, { allowNull: true }],
    ["http://localhost:5173", false, {}],
    ["http://localhost:5173", false, { devOrigins: ["http://localhost:5173"] }],
    ["http://localhost:5173", true, { dev: true, devOrigins: ["http://localhost:5173"] }],
  ];
  for (const [o, ok, extra] of origins) {
    test(`origin ${o} ${JSON.stringify(extra)}`, () => expect(originAllowed(o, { port: PORT, ...extra })).toBe(ok));
  }

  test("prefix keys match, exact keys do not", () => {
    expect(matchKey(["/api/fs/view/*"], "/api/fs/view/a/b")).toBe("/api/fs/view/*");
    expect(matchKey(["/api/fs/view/*"], "/api/fs/views")).toBeUndefined();
    expect(matchKey(["/api/session"], "/api/session/x")).toBeUndefined();
  });

  test("safeEqual needs equal length", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  test("foreign host is 403 on every path", async () => {
    const { server } = make({ static: () => new Response("ui") });
    for (const path of ["/", "/api/test.echo"]) {
      const res = await server.fetch(new Request(`${base}${path}`, { headers: { host: "evil.com" } }));
      expect(res?.status).toBe(403);
      expect(await res?.text()).toBe("Forbidden host");
    }
  });

  test("foreign origin on /api/ is 403 badOrigin, static is unchecked", async () => {
    const { server } = make({ static: () => new Response("ui") });
    const res = await post(server, "/api/test.echo", { n: 1 }, { origin: "http://evil.com" });
    expect(res?.status).toBe(403);
    expect(await res?.json()).toMatchObject({ code: "badOrigin", message: "Request from a foreign origin." });
    expect((await call(server, "/", { headers: { origin: "http://evil.com" } }))?.status).toBe(200);
  });

  test("Origin null passes only for GET /api/fs/view/*", async () => {
    const { server } = make();
    expect((await call(server, "/api/fs/view/a/b.html", { headers: { origin: "null" } }))?.status).toBe(200);
    expect((await call(server, "/api/other", { headers: { origin: "null" } }))?.status).toBe(403);
  });

  test("no CORS headers", async () => {
    const { server } = make();
    const res = await post(server, "/api/test.echo", { n: 1 }, { origin: `http://127.0.0.1:${PORT}` });
    expect(res?.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("token: missing, wrong and right", async () => {
    const { server } = make();
    for (const headers of [{} as Record<string, string>, { "x-kedalion-token": "nope" }]) {
      const res = await call(server, "/api/test.echo", { method: "POST", body: "{}", headers });
      expect(res?.status).toBe(401);
      expect(await res?.json()).toMatchObject({ code: "invalidToken", message: "This session has ended. Open Kedalion again." });
    }
    expect((await post(server, "/api/test.echo", { n: 1 }))?.status).toBe(200);
  });
});

describe("rpc", () => {
  test("a route id is served at POST /api/<id> with no-store and nosniff", async () => {
    const { server } = make();
    const res = await post(server, "/api/test.echo", { n: 7 });
    expect(await res?.json()).toEqual({ n: 7 });
    expect(res?.headers.get("cache-control")).toBe("no-store");
    expect(res?.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("unknown route and GET are 404 routeNotFound", async () => {
    const { server } = make();
    const res = await post(server, "/api/nope", {});
    expect(res?.status).toBe(404);
    expect(await res?.json()).toEqual({ kind: "notfound", code: "routeNotFound", message: "Route not found.", detail: null, params: {} });
    const get = await call(server, "/api/test.echo", { headers: { "x-kedalion-token": server.auth.token } });
    expect(get?.status).toBe(404);
  });

  test("invalid input is badRequest; non-object and bad JSON are invalidJson", async () => {
    const { server } = make();
    const bad = await post(server, "/api/test.echo", { n: "x" });
    expect(bad?.status).toBe(400);
    expect(await bad?.json()).toMatchObject({ code: "badRequest" });
    for (const body of ["[1]", "null", "{", "3"]) {
      const res = await post(server, "/api/test.echo", body);
      expect(await res?.json()).toMatchObject({ code: "invalidJson", message: "Invalid JSON." });
    }
  });

  test("AppError keeps its kind; a raw throw is logged and returned as raw", async () => {
    const { server, logged } = make();
    const a = await post(server, "/api/test.appErr", {});
    expect(a?.status).toBe(404);
    expect(await a?.json()).toMatchObject({ code: "gone" });
    const b = await post(server, "/api/test.boom", {});
    expect(b?.status).toBe(500);
    const json = await b?.json();
    expect(json).toMatchObject({ kind: "internal", code: "raw" });
    expect(JSON.stringify(json)).not.toContain("secret detail");
    expect(logged.join("\n")).toContain("secret detail");
  });

  test("body cap counts while streaming, also without content-length", async () => {
    const { server } = make();
    const ok = await post(server, "/api/test.big", { a: "x".repeat(10) });
    expect(ok?.status).toBe(200);
    const declared = await post(server, "/api/test.big", { a: "x".repeat(100) });
    expect(await declared?.json()).toMatchObject({ code: "bodyTooLarge", message: "Request body too large." });
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('{"a":"' + "x".repeat(40)));
        c.enqueue(enc.encode("y".repeat(40) + '"}'));
        c.close();
      },
    });
    const chunked = await server.fetch(
      new Request(`${base}/api/test.big`, {
        method: "POST",
        body: stream,
        headers: { host: `127.0.0.1:${PORT}`, "x-kedalion-token": server.auth.token },
        duplex: "half",
      } as RequestInit),
    );
    expect(await chunked?.json()).toMatchObject({ code: "bodyTooLarge" });
  });

  test("duplicate route key and socket path are startup errors", () => {
    const dup: RouteImpl = { def: echo, handler: () => null };
    expect(() => createServer({ port: () => 1, routes: [dup, dup] })).toThrow("Duplicate route key");
    expect(() => createServer({ port: () => 1, routes: [dup], sockets: { "/api/test.echo": () => undefined } })).toThrow("Duplicate socket path");
  });

  test("503 before ready, except the hand-off", async () => {
    const state = { ready: false };
    const { server } = make({ state, unauthenticated: { "/api/instance/open": () => new Response("hand") } });
    expect((await post(server, "/api/test.echo", { n: 1 }))?.status).toBe(503);
    expect((await call(server, "/"))?.status).toBe(503);
    expect(await (await post(server, "/api/instance/open", {}))?.text()).toBe("hand");
    state.ready = true;
    expect((await post(server, "/api/test.echo", { n: 1 }))?.status).toBe(200);
  });
});

describe("unauthenticated prefix outside /api", () => {
  test("a non-api prefix key reaches its handler without a token or origin check", async () => {
    const { server } = make({ unauthenticated: { "/mcp/*": (_req, url) => new Response(url.pathname) } });
    const res = await call(server, "/mcp/data", { method: "POST", headers: { origin: "http://evil.example" } });
    expect(await res?.text()).toBe("/mcp/data");
    expect((await call(server, "/mcpx"))?.status).toBe(404);
  });
});

describe("stream routes", () => {
  test("ndjson lines end with $end", async () => {
    const { server, closed } = make();
    const res = await post(server, "/api/test.lines", { fail: false });
    expect(res?.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = res!.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toBe("1\n");
    await reader.cancel();
    await Bun.sleep(5);
    expect(closed.value).toBe(true);
  });

  test("an error after the first line is a $error line", async () => {
    const { server } = make();
    const res = await post(server, "/api/test.lines", { fail: true });
    expect(((await res?.text()) ?? "").trim().split("\n")).toEqual(["1", '{"$error":{"kind":"invalid","code":"nope","message":"Nope."}}']);
  });
});

describe("session and sockets", () => {
  test("a launch code is traded once for the token", async () => {
    const { server } = make();
    const code = server.auth.issueCode();
    const ok = await call(server, "/api/session", { method: "POST", body: JSON.stringify({ code }) });
    expect(await ok?.json()).toEqual({ token: server.auth.token });
    const again = await call(server, "/api/session", { method: "POST", body: JSON.stringify({ code }) });
    expect(again?.status).toBe(401);
    expect(await again?.json()).toMatchObject({ code: "invalidCode", message: "This link has already been used or has expired. Open the app again." });
  });

  test("ticket checks: method, ticket, upgrade header, one use", async () => {
    const { server } = make();
    const ws = { upgrade: "websocket" };
    const t1 = server.auth.issueTicket();
    expect((await call(server, `/api/term?t=${t1}`, { method: "POST" }))?.status).toBe(405);
    expect(await (await call(server, `/api/term?t=${t1}`, { method: "POST" }))?.json()).toMatchObject({ code: "methodNotAllowed" });
    const bad = await call(server, "/api/term?t=zzz", { headers: ws });
    expect(bad?.status).toBe(401);
    expect(await bad?.json()).toMatchObject({ code: "invalidTicket", message: "Invalid or expired socket ticket." });
    const noUp = await call(server, `/api/term?t=${t1}`);
    expect(noUp?.status).toBe(400);
    expect(await noUp?.json()).toMatchObject({ code: "upgradeRequired" });
    expect(await (await call(server, `/api/term?t=${t1}`, { headers: ws }))?.text()).toBe("upgraded");
    expect((await call(server, `/api/term?t=${t1}`, { headers: ws }))?.status).toBe(401);
  });
});

describe("auth tokens", () => {
  test("shapes and lengths", () => {
    const a = createAuth();
    expect(a.token).toMatch(/^[0-9a-f]{48}$/);
    expect(a.issueCode()).toMatch(/^[0-9a-f]{32}$/);
    expect(a.issueTicket()).toMatch(/^[0-9a-f]{32}$/);
    expect(randomHex(4)).toMatch(/^[0-9a-f]{8}$/);
  });

  test("code expires after 60 s, ticket after 30 s", () => {
    let t = 0;
    const a = createAuth({ now: () => t });
    const code = a.issueCode();
    const ticket = a.issueTicket();
    t = 30_001;
    expect(a.consumeTicket(ticket)).toBe(false);
    expect(a.exchangeCode(code)).toBe(a.token);
    const code2 = a.issueCode();
    t += 60_001;
    expect(a.exchangeCode(code2)).toBeUndefined();
  });

  test("at most 32 outstanding, oldest dropped", () => {
    const a = createAuth();
    const codes = Array.from({ length: 33 }, () => a.issueCode());
    expect(a.exchangeCode(codes[0]!)).toBeUndefined();
    expect(a.exchangeCode(codes[32]!)).toBe(a.token);
    const tickets = Array.from({ length: 33 }, () => a.issueTicket());
    expect(a.consumeTicket(tickets[0]!)).toBe(false);
    expect(a.consumeTicket(tickets[1]!)).toBe(true);
  });

  test("--dev keeps the first code valid", () => {
    let t = 0;
    const a = createAuth({ dev: true, now: () => t });
    const first = a.issueCode();
    const second = a.issueCode();
    t = 10 * 60_000;
    expect(a.exchangeCode(first)).toBe(a.token);
    expect(a.exchangeCode(first)).toBe(a.token);
    expect(a.exchangeCode(second)).toBeUndefined();
    for (let i = 0; i < 40; i++) a.issueCode();
    expect(a.exchangeCode(first)).toBe(a.token);
  });
});
