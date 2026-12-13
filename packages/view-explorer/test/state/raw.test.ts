import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RpcError } from "../../../ui/src/core/rpc";
import { fetchRaw, uploadFile } from "../../src/state/raw";

const saved = ["fetch", "sessionStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

let calls: { url: string; init: RequestInit }[] = [];
const answer = (handler: () => Response | Promise<Response>) => {
  calls = [];
  define("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler();
  });
};

beforeAll(() => define("sessionStorage", { getItem: (k: string) => (k === "kedalion.token" ? "tok" : null) }));
afterAll(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
});

const ref = { project: "p1", path: "a b/c&.txt" };
const headers = () => calls[0]!.init.headers as Record<string, string>;

describe("fetchRaw and uploadFile", () => {
  test("fetchRaw sends the token, the limit and the signal", async () => {
    answer(() => new Response("bytes"));
    const signal = new AbortController().signal;
    const blob = await fetchRaw(ref, { limit: 10, signal });
    expect(await blob.text()).toBe("bytes");
    expect(calls[0]!.url).toBe("/api/fs/raw?root=p1&path=a+b%2Fc%26.txt&limit=10");
    expect(calls[0]!.init.signal).toBe(signal);
    expect(headers()["x-kedalion-token"]).toBe("tok");
  });

  test("uploadFile posts the body and returns the entry", async () => {
    const entry = { name: "c&.txt", kind: "file", size: 2, mtime: 1, etag: "e" };
    answer(() => Response.json(entry));
    const body = new Blob(["hi"]);
    expect(await uploadFile(ref, body, { onExisting: "keepBoth" })).toEqual(entry as never);
    expect(calls[0]!.url).toBe("/api/fs/upload?root=p1&path=a+b%2Fc%26.txt&onExisting=keepBoth");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBe(body);
    expect(headers()["x-kedalion-token"]).toBe("tok");
  });

  test("errors are RpcError with the server's code", async () => {
    answer(() => Response.json({ kind: "invalid", code: "exists", message: "There." }, { status: 400 }));
    const e = await uploadFile(ref, new Blob()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect(e).toMatchObject({ status: 400, kind: "invalid", code: "exists", message: "There." });
    answer(() => new Response("oops", { status: 500 }));
    expect(await fetchRaw(ref).catch((x: unknown) => x)).toMatchObject({ kind: "internal", code: "http500" });
    answer(() => Promise.reject(new TypeError("down")));
    expect(await fetchRaw(ref).catch((x: unknown) => x)).toMatchObject({ code: "network" });
  });

  test("an abort is not turned into an RpcError", async () => {
    const abort = new AbortController();
    abort.abort();
    const error = new DOMException("stop", "AbortError");
    answer(() => Promise.reject(error));
    expect(await fetchRaw(ref, { signal: abort.signal }).catch((x: unknown) => x)).toBe(error);
  });
});
