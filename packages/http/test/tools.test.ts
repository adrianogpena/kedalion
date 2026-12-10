import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import type { DataEnvironment, DataStore, HttpLogRow } from "@kedalion/contract/data-store";
import type { ToolCtx } from "@kedalion/mcp";
import { serve } from "@kedalion/platform/serve";
import { httpHost, httpRoutes, restBody, restSend } from "../src";


let server: ReturnType<typeof serve>;
let base: string;
let rows: HttpLogRow[];
let envs: DataEnvironment[];
let toolCtx: ToolCtx;
let picks: Set<string>;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "kd-http-"));
  server = serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/json") return Response.json({ status: "ok", items: [{ id: 7 }] });
      if (url.pathname === "/big") return new Response(`${"a".repeat(5000)}\nneedle line\n`, { headers: { "content-type": "text/plain" } });
      if (url.pathname === "/bin") return new Response(new Uint8Array([137, 80, 0, 71, 0, 1]), { headers: { "content-type": "image/png" } });
      return new Response("ok");
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => server.stop(true));

beforeEach(() => {
  rows = [];
  picks = new Set();
  envs = [
    { id: "e1", name: "Dev", hosts: ["127.0.0.1"], vars: [{ name: "who", value: "env", secret: false, enabled: true }] },
    { id: "e2", name: "Other", hosts: [], vars: [] },
  ];
  const store = {
    environments: {
      get: (id: string) => envs.find((e) => e.id === id),
      getByName: (n: string) => envs.find((e) => e.name.toLowerCase() === n.toLowerCase()),
      list: () => envs,
      resolveSecret: async () => undefined,
    },
    httpLog: { append: (row: HttpLogRow) => rows.push(row) },
  } as unknown as DataStore;
  const ctx = {
    origin: () => "http://127.0.0.1:1",
    stores: { data: store, dialog: { takeSaveTarget: (p: string) => picks.delete(p) } },
  };
  httpHost.set({ ctx: ctx as never });
  toolCtx = {
    mctx: { ctx } as never,
    callId: "c1",
    signal: new AbortController().signal,
    caller: { launchId: "l1", projectId: null },
    log: { error() {}, warn() {}, info() {}, debug() {} },
  };
});

const sendTool = (args: Record<string, unknown>) => restSend.handler(toolCtx, restSend.input.parse(args)) as Promise<{ text: string } | string>;
const bodyTool = (args: Record<string, unknown>) => restBody.handler(toolCtx, restBody.input.parse(args)) as { text: string };
const textOf = (r: { text: string } | string) => (typeof r === "string" ? r : r.text);
const failure = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return (e as AppError).message;
  }
  throw new Error("did not fail");
};

describe("rest_send", () => {
  test("variables without an environment are not guessed", async () => {
    const msg = await failure(sendTool({ url: `${base}/{{path}}`, headers: { a: "{{tok}}" } }));
    expect(msg).toContain("The request uses {{path}}, {{tok}} but no environment was given.");
    expect(msg).toContain("do not choose one. Saved: Dev, Other");
    expect(rows).toHaveLength(0);
  });

  test("vars and built-ins count as given", async () => {
    const r = textOf(await sendTool({ url: `${base}/{{path}}`, headers: { a: "{{$uuid}}" }, vars: { path: "json" } }));
    expect(r.split("\n")[0]).toContain("200 OK");
  });

  test("an unknown environment lists the saved ones", async () => {
    expect(await failure(sendTool({ url: `${base}/json`, environment: "nope" }))).toBe('Unknown environment "nope". Saved: Dev, Other');
  });

  test("environment by case-insensitive name and an unknown method", async () => {
    const r = textOf(await sendTool({ url: `${base}/{{who}}`, environment: "dev" }));
    expect(r).toContain("200 OK");
    expect(await failure(sendTool({ url: base, method: "fetch" }))).toBe("Unknown method FETCH. Use GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS.");
  });

  test("query is appended and assertions pass or fail", async () => {
    const ok = textOf(await sendTool({ url: `${base}/json`, query: { a: "x y" }, expectStatus: "2xx", expectJson: { "$.status": "ok", "$.items[0].id": 7 } }));
    expect(ok).toContain("/json?a=x%20y");
    expect(ok.split("\n").at(-1)).toBe("ASSERT PASS (3/3)");
    const bad = await sendTool({ url: `${base}/json`, expectStatus: "404", expectBody: "zzz" });
    expect(bad.constructor.name).toBe("ToolErrorResult");
    const msg = textOf(bad);
    expect(msg).toStartWith("200 OK");
    expect(msg).not.toContain("assert_failed");
    expect(msg.split("\n").at(-1)).toBe("ASSERT FAIL (0/2 passed): status 200, expected 404; body does not contain \"zzz\"");
  });

  test("a long body is cut with the id and rest_body reads on", async () => {
    const r = textOf(await sendTool({ url: `${base}/big`, limit: 100 }));
    const m = /chars 0-100 of \d+; rest: rest_body id=(\S+) offset=100\)/.exec(r);
    expect(m).not.toBeNull();
    const more = bodyTool({ id: m![1], grep: "needle" }).text;
    expect(more).toContain("needle line");
    expect(bodyTool({ id: m![1], offset: 100, limit: 100 }).text).toMatch(/^chars 100-200 of \d+; next offset=200\n/);
  });

  test("rest_body: unknown id and binary body", async () => {
    expect(await failure(() => bodyTool({ id: "nope" }))).toContain("no longer kept");
    const r = textOf(await sendTool({ url: `${base}/bin` }));
    expect(r).toContain("body: binary, 6 B; not shown");
  });

  test("saveTo refuses a relative path and an existing file, writes text and bytes", async () => {
    expect(await failure(sendTool({ url: `${base}/json`, saveTo: "rel.json" }))).toContain("absolute path");
    const existing = join(dir, "exists.txt");
    await writeFile(existing, "x");
    expect(await failure(sendTool({ url: `${base}/json`, saveTo: existing }))).toContain("already exists");
    const target = join(dir, "sub", "picked.json");
    const r = textOf(await sendTool({ url: `${base}/json`, select: "$.items", saveTo: target }));
    expect(r).toContain(`body saved to ${target}`);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual([{ id: 7 }]);
    const bin = join(dir, "img.png");
    await sendTool({ url: `${base}/bin`, saveTo: bin });
    expect([...new Uint8Array(await readFile(bin))]).toEqual([137, 80, 0, 71, 0, 1]);
  });

  test("calls are logged with the caller", async () => {
    await sendTool({ url: `${base}/json`, method: "post", body: "{}" });
    expect(rows[0]).toMatchObject({ source: "mcp", caller: "l1", method: "POST", write: true, status: 200 });
  });
});

describe("data.http routes", () => {
  const route = (id: string) => httpRoutes.find((r) => r.def.id === id)!;
  const call = async (id: string, input: unknown) => {
    const r = route(id);
    return (await r.handler(r.def.input.parse(input), { signal: new AbortController().signal, req: new Request(base) })) as any;
  };

  test("send, body and save with a picked target", async () => {
    const info = await call("data.http.send", { request: { method: "GET", url: `${base}/json` } });
    expect(info.status).toBe(200);
    expect(rows[0]!.source).toBe("ui");
    expect(JSON.parse((await call("data.http.body", { id: info.id })).text).status).toBe("ok");
    const target = join(dir, "ui-save.json");
    picks.add(target);
    expect(await call("data.http.save", { id: info.id, target })).toMatchObject({ ok: true });
    expect(JSON.parse(await readFile(target, "utf8")).status).toBe("ok");
  });

  test("save refuses a path that was not picked", async () => {
    const info = await call("data.http.send", { request: { method: "GET", url: `${base}/json` } });
    const target = join(dir, "not-picked.json");
    try {
      await call("data.http.save", { id: info.id, target });
      throw new Error("saved");
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe("notASaveTarget");
      expect((e as AppError).message).toBe("Choose where to save first.");
    }
    expect(await Bun.file(target).exists()).toBe(false);
  });

  test("an expired id gives the expiry text, a binary body gives its size", async () => {
    await expect(call("data.http.body", { id: "gone" })).rejects.toThrow("no longer kept");
    const info = await call("data.http.send", { request: { method: "GET", url: `${base}/bin` } });
    expect(await call("data.http.body", { id: info.id })).toEqual({ binary: true, size: 6 });
  });
});
