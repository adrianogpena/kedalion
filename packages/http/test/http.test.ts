import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { DataEnvironment, DataStore, HttpLogRow } from "@kedalion/contract/data-store";
import { serve } from "@kedalion/platform/serve";
import { assert } from "../src/assert";
import { createBodyStore } from "../src/body-store";
import { send, type HttpCtx } from "../src/execute";
import { createResolver } from "../src/resolve";
import { hostAllowed, isOwnOrigin } from "../src/secrets";

let server: ReturnType<typeof serve>;
let base: string;
let rows: HttpLogRow[];
let envs: DataEnvironment[];
let ctx: HttpCtx;

const SECRET = "s3cr3t-token-value";

beforeAll(() => {
  server = serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/echo") {
        return Response.json({ method: req.method, headers: Object.fromEntries(req.headers), body: await req.text() });
      }
      if (url.pathname === "/big") return new Response("a".repeat(5000), { headers: { "content-type": "text/plain" } });
      if (url.pathname === "/slow") {
        await Bun.sleep(1600);
        return new Response("late");
      }
      if (url.pathname === "/redir") return new Response(null, { status: Number(url.searchParams.get("status") ?? 302), headers: { location: url.searchParams.get("to")! } });
      if (url.pathname === "/bin") return new Response(new Uint8Array([137, 80, 0, 71, 0, 1]), { headers: { "content-type": "image/png" } });
      if (url.pathname === "/leak") return new Response(`token=${SECRET}`, { headers: { "x-echo": SECRET } });
      return new Response("ok");
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

beforeEach(() => {
  rows = [];
  envs = [
    {
      id: "e1",
      name: "Dev",
      hosts: ["127.0.0.1"],
      vars: [
        { name: "who", value: "env", secret: false, enabled: true },
        { name: "token", value: "", secret: true, enabled: true },
        { name: "off", value: "x", secret: false, enabled: false },
      ],
    },
    { id: "e2", name: "Other", hosts: ["example.com"], vars: [{ name: "token", value: "", secret: true, enabled: true }] },
  ];
  const store = {
    environments: {
      get: (id: string) => envs.find((e) => e.id === id),
      getByName: (n: string) => envs.find((e) => e.name.toLowerCase() === n.toLowerCase()),
      list: () => envs,
      resolveSecret: async () => SECRET,
    },
    httpLog: { append: (row: HttpLogRow) => rows.push(row) },
  } as unknown as DataStore;
  ctx = { origin: () => "http://127.0.0.1:1", stores: { data: store } };
});

const opts = (extra: object = {}) => ({ ctx, client: "mcp" as const, caller: "l1", ...extra });
const echo = async (res: { text?: string }) => JSON.parse(res.text!);

describe("send", () => {
  test("echo round trip sends method, body and headers", async () => {
    const res = await send({ method: "POST", url: `${base}/echo`, headers: [["X-A", "1"]], body: "hello" }, opts());
    const got = await echo(res);
    expect(res.status).toBe(200);
    expect(got.method).toBe("POST");
    expect(got.body).toBe("hello");
    expect(got.headers["x-a"]).toBe("1");
    expect(Object.keys(got.headers).filter((h) => h.includes("token") || h === "authorization" || h === "cookie")).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "mcp", caller: "l1", write: true, method: "POST", status: 200, error: null });
  });

  test("a body above the cap is cut and marked", async () => {
    const res = await send({ method: "GET", url: `${base}/big` }, opts({ maxBytes: 100 }));
    expect(res.truncated).toBe(true);
    expect(res.size).toBe(100);
    expect(res.text).toBe("a".repeat(100));
  });

  test("a slow response gives httpTimeout", async () => {
    const err = await send({ method: "GET", url: `${base}/slow`, timeoutMs: 1000 }, opts()).catch((e) => e);
    expect(err.code).toBe("httpTimeout");
    expect(rows[0]!.error).toBe("httpTimeout");
    expect(rows[0]!.status).toBe(0);
  });

  test("redirects are followed by default and kept as 302 when disabled", async () => {
    const url = `${base}/redir?to=${encodeURIComponent(`${base}/echo`)}`;
    const followed = await send({ method: "GET", url }, opts());
    expect(followed.status).toBe(200);
    expect(followed.redirected).toBe(true);
    expect(followed.url).toBe(`${base}/echo`);
    const kept = await send({ method: "GET", url, followRedirects: false }, opts());
    expect(kept.status).toBe(302);
    expect(kept.redirected).toBe(false);
  });

  test("a 302 on POST switches to GET and drops the body", async () => {
    const url = `${base}/redir?to=${encodeURIComponent(`${base}/echo`)}`;
    const got = await echo(await send({ method: "POST", url, body: "x", headers: [["Content-Type", "text/plain"]] }, opts()));
    expect(got.method).toBe("GET");
    expect(got.body).toBe("");
  });

  test("a secret does not follow a redirect to a host that is not allowed", async () => {
    const to = `http://localhost:${server.port}/echo`;
    const url = `${base}/redir?to=${encodeURIComponent(to)}`;
    const err = await send({ method: "GET", url, headers: [["X-Key", "{{token}}"]] }, opts({ environment: "Dev" })).catch((e) => e);
    expect(err.code).toBe("secret_host_not_allowed");
    const plain = await send({ method: "GET", url }, opts({ environment: "Dev" })).catch((e) => e);
    expect(plain.code).not.toBe("secret_host_not_allowed");
  });

  test("a secret is refused for a host outside the environment hosts", async () => {
    const err = await send({ method: "GET", url: `${base}/echo`, headers: [["X-Key", "{{token}}"]] }, opts({ environment: "Other" })).catch((e) => e);
    expect(err.code).toBe("secret_host_not_allowed");
    expect(err.message).toContain("{{token}}");
  });

  test("a secret is sent, echoes are redacted and the log URL is masked", async () => {
    const res = await send({ method: "GET", url: `${base}/leak?k={{token}}`, headers: [["X-Key", "{{token}}"]] }, opts({ environment: "dev" }));
    expect(res.text).toBe("token={{token}}");
    expect(res.headers.find(([n]) => n === "x-echo")![1]).toBe("{{token}}");
    expect(rows[0]!.url).toBe(`${base}/leak?k={{token}}`);
    const got = await echo(await send({ method: "GET", url: `${base}/echo`, headers: [["X-Key", "{{token}}"]] }, opts({ environment: "Dev" })));
    expect(got.headers["x-key"]).toBe("{{token}}");
  });

  test("own origin is refused, redirect targets included", async () => {
    const own = { ...ctx, origin: () => base };
    const direct = await send({ method: "GET", url: `${base}/echo` }, opts({ ctx: own })).catch((e) => e);
    expect(direct.code).toBe("own_origin_refused");
    const via = `${base}/redir?to=${encodeURIComponent("http://localhost:1/x")}`;
    const hop = await send({ method: "GET", url: via }, opts({ ctx: { ...ctx, origin: () => "http://127.0.0.1:1" } })).catch((e) => e);
    expect(hop.code).toBe("own_origin_refused");
  });

  test("a binary body has no text", async () => {
    const res = await send({ method: "GET", url: `${base}/bin` }, opts());
    expect(res.binary).toBe(true);
    expect(res.text).toBeUndefined();
    expect(res.size).toBe(6);
    expect(res.fileName).toBe("bin");
  });

  test("a client abort is rethrown as is", async () => {
    const ac = new AbortController();
    const reason = new Error("stop");
    const p = send({ method: "GET", url: `${base}/slow` }, opts({ signal: ac.signal })).catch((e) => e);
    setTimeout(() => ac.abort(reason), 50);
    expect(await p).toBe(reason);
  });

  test("a refused port gives httpFailed", async () => {
    const tmp = serve({ port: 0, fetch: () => new Response("x") });
    const port = tmp.port;
    tmp.stop(true);
    const err = await send({ method: "GET", url: `http://127.0.0.1:${port}/` }, opts()).catch((e) => e);
    expect(err.code).toBe("httpFailed");
    expect(err.message).toBe("The request failed.");
    expect(typeof err.detail).toBe("string");
  });

  test("form bodies are urlencoded and multipart text", async () => {
    const urlenc = await echo(await send({ method: "POST", url: `${base}/echo`, bodyKind: "form", form: [["a", "1 2"], ["b", "x&y"]] }, opts()));
    expect(urlenc.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(urlenc.body).toBe("a=1+2&b=x%26y");
    const multi = await echo(
      await send({ method: "POST", url: `${base}/echo`, bodyKind: "multipart", headers: [["Content-Type", "x/y"]], form: [["a", "1"]] }, opts()),
    );
    expect(multi.headers["content-type"]).toStartWith("multipart/form-data; boundary=");
    expect(multi.body).toContain('name="a"');
  });

  test("unknown variables fail before sending and list every name", async () => {
    const err = await send({ method: "GET", url: `${base}/{{a}}`, headers: [["X", "{{b}} {{a}}"]], body: "{{c}}" } as never, opts()).catch((e) => e);
    expect(err.code).toBe("unknownVariable");
    expect(err.message).toBe("Unknown variables: a, b, c.");
    expect(err.params.names).toEqual(["a", "b", "c"]);
    expect(rows[0]).toMatchObject({ status: 0, error: "unknownVariable" });
  });

  test("vars win over the environment; disabled variables are unknown", async () => {
    const req = { method: "POST", url: `${base}/echo`, body: "{{who}}" };
    expect((await echo(await send(req, opts({ environment: "Dev" })))).body).toBe("env");
    expect((await echo(await send(req, opts({ environment: "Dev", vars: { who: "call" } })))).body).toBe("call");
    const err = await send({ ...req, body: "{{off}}" }, opts({ environment: "Dev" })).catch((e) => e);
    expect(err.params.names).toEqual(["off"]);
  });

  test("an unknown environment lists the saved ones", async () => {
    const err = await send({ method: "GET", url: `${base}/` }, opts({ environment: "nope" })).catch((e) => e);
    expect(err.message).toBe('Unknown environment "nope". Saved: Dev, Other');
  });

  test("validation does not clamp", async () => {
    expect((await send({ method: "TRACE", url: base }, opts()).catch((e) => e)).code).toBe("badMethod");
    expect((await send({ method: "GET", url: "ftp://x" }, opts()).catch((e) => e)).code).toBe("badUrl");
    expect((await send({ method: "GET", url: base, body: "x" }, opts()).catch((e) => e)).code).toBe("bodyNotAllowed");
    expect((await send({ method: "GET", url: base, headers: [["a b", "x"]] }, opts()).catch((e) => e)).code).toBe("badHeader");
    expect((await send({ method: "GET", url: base, timeoutMs: 10 }, opts()).catch((e) => e)).message).toBe("The timeout must be 1000 to 300000 ms.");
  });

  test("log: false and keepBody: false", async () => {
    const res = await send({ method: "GET", url: `${base}/echo` }, opts({ log: false, keepBody: false }));
    expect(rows).toHaveLength(0);
    const { bodyStore } = await import("../src/body-store");
    expect(bodyStore.get(res.id)).toBeUndefined();
  });
});

describe("resolver", () => {
  test("one clock reading, fresh uuid and randomInt per use", async () => {
    let t = 1_700_000_000_000;
    const r = createResolver({ now: () => (t += 5000) });
    const a = await r.resolve("{{$timestamp}} {{$isoTimestamp}}");
    await Bun.sleep(5);
    const b = await r.resolve("{{ $timestamp }} {{$isoTimestamp}}");
    expect(a).toBe(b);
    expect(a).toBe(`1700000005 ${new Date(1_700_000_005_000).toISOString()}`);
    const ids = (await r.resolve("{{$uuid}} {{$uuid}}")).split(" ");
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    const ints = (await r.resolve(Array(40).fill("{{$randomInt}}").join(" "))).split(" ").map(Number);
    expect(new Set(ints).size).toBeGreaterThan(1);
    expect(ints.every((n) => Number.isInteger(n) && n >= 0 && n <= 1000)).toBe(true);
  });

  test("prototype keys are not variables", async () => {
    const r = createResolver({ vars: {} });
    expect(await r.resolve("{{toString}} {{constructor}}")).toBe("{{toString}} {{constructor}}");
    expect(r.missing()).toEqual(["toString", "constructor"]);
  });
});

describe("secrets", () => {
  test("host matching", () => {
    const u = (s: string) => new URL(s);
    expect(hostAllowed(["api.x.com"], u("https://API.x.com/a"))).toBe(true);
    expect(hostAllowed(["api.x.com:8443"], u("https://api.x.com/a"))).toBe(false);
    expect(hostAllowed(["api.x.com:443"], u("https://api.x.com/a"))).toBe(true);
    expect(hostAllowed(["*.x.com"], u("https://a.b.x.com"))).toBe(true);
    expect(hostAllowed(["*.x.com"], u("https://x.com"))).toBe(false);
    expect(hostAllowed(["[::1]:3000"], u("http://[::1]:3000/"))).toBe(true);
    expect(hostAllowed([], u("http://a.com"))).toBe(false);
  });

  test("own origin", () => {
    expect(isOwnOrigin(new URL("http://LOCALHOST:4000/x"), "http://127.0.0.1:4000")).toBe(true);
    expect(isOwnOrigin(new URL("http://localhost:4001/x"), "http://127.0.0.1:4000")).toBe(false);
    expect(isOwnOrigin(new URL("http://[::1]/"), "http://127.0.0.1:80")).toBe(true);
    expect(isOwnOrigin(new URL("http://example.com:4000/"), "http://127.0.0.1:4000")).toBe(false);
  });
});

describe("assert", () => {
  test("status, body and json", () => {
    const text = '{"a":{"b":1},"c":[1,2],"d":"x"}';
    expect(assert({ expectStatus: "200,2xx", expectBody: "", expectJson: { "$.a.b": "1", "$.c": "[1,2]", "$.d": "x" } }, { status: 201 }, text).line).toBe("ASSERT PASS (5/5)");
    const bad = assert({ expectStatus: "200,201", expectBody: "zzz", expectJson: { "$.a.b": "2", "$.nope": "1" } }, { status: 404 }, text);
    expect(bad.failed).toEqual(['status 404, expected 200,201', 'body does not contain "zzz"', "$.a.b is 1, expected 2", "$.nope is missing, expected 1"]);
    expect(bad.line).toStartWith("ASSERT FAIL (0/4 passed): ");
    expect(assert({ expectJson: { "$.a": "1" } }, { status: 200 }, "not json").failed).toEqual(["$.a is missing, expected 1"]);
    expect(assert({}, { status: 200 }, "").line).toBeUndefined();
  });
});

describe("body store", () => {
  test("byte LRU and lazy TTL", () => {
    let now = 0;
    const store = createBodyStore({ maxBytes: 10, ttlMs: 100, now: () => now });
    const body = (n: number) => ({ bytes: new Uint8Array(n), contentType: "text/plain", url: "http://x/" });
    store.put("a", body(4));
    store.put("b", body(4));
    expect(store.get("a")).toBeDefined();
    store.put("c", body(4));
    expect(store.get("b")).toBeUndefined();
    expect(store.get("a")).toBeDefined();
    now = 101;
    expect(store.get("a")).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  test("get with a view: select, grep, window", () => {
    const store = createBodyStore();
    store.put("j", { bytes: new TextEncoder().encode('{"a":["x","y"],"s":"raw"}'), contentType: "application/json", url: "http://x/" });
    expect(store.get("j", { select: "$.s" })!.view!.out).toBe("raw");
    expect(store.get("j", { select: "$.zz" })!.view!.out).toBe("(no value at $.zz)");
    expect(store.get("j", { grep: "y" })!.view!.out).toBe('    "x",\n    "y"\n  ],');
    expect(store.get("j", { limit: 100, offset: 5 })!.view).toMatchObject({ start: 5, end: 47, total: 47 });
    expect(store.get("nope")).toBeUndefined();
  });
});
