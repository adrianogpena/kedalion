import { describe, expect, test } from "bun:test";
import { useDom } from "./dom";

const nativeFetch = globalThis.fetch;
const nativeWebSocket = globalThis.WebSocket;
const nativeRequest = globalThis.Request;
const nativeResponse = globalThis.Response;

describe("useDom", () => {
  useDom();

  test("provides a document", () => {
    const el = document.createElement("div");
    el.textContent = "x";
    document.body.append(el);
    expect(document.body.textContent).toBe("x");
  });

  test("fetch and friends stay native and reach a real server", async () => {
    expect(globalThis.fetch).toBe(nativeFetch);
    expect(globalThis.WebSocket).toBe(nativeWebSocket);
    expect(globalThis.Request).toBe(nativeRequest);
    expect(globalThis.Response).toBe(nativeResponse);
    const server = Bun.serve({ port: 0, fetch: () => new Response("pong") });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(await res.text()).toBe("pong");
    } finally {
      await server.stop(true);
    }
  });
});

describe("after useDom", () => {
  test("the document is gone", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
  });
});
