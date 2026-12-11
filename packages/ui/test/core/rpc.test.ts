import { afterEach, beforeEach, expect, test } from "bun:test";
import { connection, timing } from "../../src/core/internal";
import { RpcError, rpc, rpcStream, startSession } from "../../src/core/rpc";
import { fakeFetch, json, ndjson, restoreFetch, stubBrowser } from "./fakes";

let env: ReturnType<typeof stubBrowser>;

beforeEach(() => {
  env = stubBrowser("http://127.0.0.1:27610/?c=abc&x=1#/agents");
  connection.set("connecting");
  timing.startingRetryMs = 1;
});

afterEach(() => restoreFetch());

test("startSession trades the code, keeps the token and strips c", async () => {
  const f = fakeFetch(() => json(200, { token: "tok" }));
  await startSession();
  expect(f.calls[0]).toMatchObject({ path: "/api/session", body: { code: "abc" } });
  expect(f.calls[0]?.headers["x-kedalion-token"]).toBeUndefined();
  expect(env.storage.get("kedalion.token")).toBe("tok");
  expect(env.location().search).toBe("?x=1");
  expect(env.location().hash).toBe("#/agents");

  const g = fakeFetch(() => json(200, { ok: 1 }));
  await rpc("info", {});
  expect(g.calls[0]).toMatchObject({ path: "/api/info", body: {} });
  expect(g.calls[0]?.headers["x-kedalion-token"]).toBe("tok");
});

test("a reload without code reads the token from sessionStorage", async () => {
  stubBrowser("http://127.0.0.1:27610/#/x");
  const env2 = stubBrowser("http://127.0.0.1:27610/#/x");
  env2.storage.set("kedalion.token", "kept");
  const f = fakeFetch(() => json(200, null));
  await startSession();
  await rpc("info");
  expect(f.calls[0]?.headers["x-kedalion-token"]).toBe("kept");
});

test("an error body becomes an RpcError", async () => {
  fakeFetch(() => json(400, { kind: "invalid", code: "badRequest", message: "Invalid request.", detail: [1], params: { a: 1 } }));
  const err = await rpc("config.patch", {}).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(RpcError);
  expect(err).toMatchObject({ status: 400, kind: "invalid", code: "badRequest", message: "Invalid request.", detail: [1], params: { a: 1 } });
  expect(connection.get()).toBe("connecting");
});

test("a body that is not an error shape maps to internal", async () => {
  fakeFetch(() => new Response("oops", { status: 502 }));
  const err = await rpc("info").catch((e: unknown) => e);
  expect(err).toMatchObject({ status: 502, kind: "internal", code: "http502" });
});

test("401 ends the connection", async () => {
  fakeFetch(() => json(401, { kind: "forbidden", code: "invalidToken", message: "This session has ended. Open Kedalion again.", detail: null, params: {} }));
  const err = await rpc("info").catch((e: unknown) => e);
  expect(err).toMatchObject({ status: 401, code: "invalidToken" });
  expect(connection.get()).toBe("ended");
});

test("503 Starting is retried", async () => {
  let n = 0;
  const f = fakeFetch(() => (++n < 3 ? json(503, { kind: "internal", code: "starting", message: "Starting", detail: null, params: {} }) : json(200, { v: 1 })));
  expect(await rpc("info")).toEqual({ v: 1 });
  expect(f.calls.length).toBe(3);
});

test("a failed fetch is a network RpcError", async () => {
  fakeFetch(() => {
    throw new TypeError("down");
  });
  const err = await rpc("info").catch((e: unknown) => e);
  expect(err).toMatchObject({ status: 0, kind: "internal", code: "network" });
});

test("rpcStream delivers lines across chunks and resolves at $end", async () => {
  fakeFetch(() => ndjson([JSON.stringify({ a: 1 }), JSON.stringify({ a: 2 }), JSON.stringify({ $end: true })], { split: true }));
  const lines: unknown[] = [];
  await rpcStream("explorer.search", {}, (l) => lines.push(l));
  expect(lines).toEqual([{ a: 1 }, { a: 2 }]);
});

test("rpcStream rejects with the $error line", async () => {
  fakeFetch(() => ndjson([JSON.stringify({ a: 1 }), JSON.stringify({ $error: { kind: "internal", code: "boom", message: "Boom." } })]));
  const lines: unknown[] = [];
  const err = await rpcStream("explorer.search", {}, (l) => lines.push(l)).catch((e: unknown) => e);
  expect(lines).toEqual([{ a: 1 }]);
  expect(err).toMatchObject({ kind: "internal", code: "boom", message: "Boom." });
});

test("rpcStream without an end line is a dropped stream", async () => {
  fakeFetch(() => ndjson([JSON.stringify({ a: 1 })]));
  const err = await rpcStream("explorer.search", {}, () => {}).catch((e: unknown) => e);
  expect(err).toMatchObject({ code: "streamDropped" });
});

test("rpcStream resolves quietly when aborted", async () => {
  const ac = new AbortController();
  fakeFetch(() => {
    ac.abort();
    throw new DOMException("aborted", "AbortError");
  });
  await rpcStream("explorer.search", {}, () => {}, ac.signal);
});
