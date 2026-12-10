import { describe, expect, test } from "bun:test";
import { createFakeClient } from "../src/fake";
import { createInterceptor, matchRule, patternMatches } from "../src/intercept";
import { createSessionManager } from "../src/session-manager";

describe("patternMatches", () => {
  test("without * the URL only has to contain the text", () => {
    expect(patternMatches("/api/users", "https://x.test/api/users?id=1")).toBe(true);
    expect(patternMatches("/api/orders", "https://x.test/api/users")).toBe(false);
  });

  test("* matches any text and the whole URL", () => {
    expect(patternMatches("https://x.test/*.png", "https://x.test/a/b.png")).toBe(true);
    expect(patternMatches("https://x.test/*.png", "https://x.test/a/b.png?v=1")).toBe(false);
    expect(patternMatches("*", "https://x.test/")).toBe(true);
  });

  test("regex characters in the pattern are literal", () => {
    expect(patternMatches("a.b*", "aXb/1")).toBe(false);
    expect(patternMatches("a.b*", "a.b/1")).toBe(true);
  });
});

describe("matchRule", () => {
  const rules = [
    { id: "1", enabled: false, pattern: "/api", action: "block" as const },
    { id: "2", enabled: true, pattern: "/api", action: "mock" as const },
  ];
  test("skips disabled rules", () => {
    expect(matchRule(rules, "https://x.test/api")?.id).toBe("2");
  });
});

const hooks = () => {
  const log: string[] = [];
  return {
    log,
    opts: {
      enable: async (d: string) => void log.push(`enable ${d}`),
      release: async (d: string) => void log.push(`release ${d}`),
    },
  };
};

describe("createInterceptor", () => {
  test("blocks, mocks, modifies and continues requests", () => {
    const fake = createFakeClient();
    const h = hooks();
    const i = createInterceptor(
      fake.session("s"),
      [
        { id: "a", enabled: true, pattern: "/blocked", action: "block" },
        { id: "b", enabled: true, pattern: "/mocked", action: "mock", status: 404, body: "x" },
        { id: "c", enabled: true, pattern: "/mod", action: "modify", headers: { "x-a": "1" } },
      ],
      h.opts,
    );
    expect(h.log).toEqual(["enable Fetch"]);
    expect(fake.methods("s")).toEqual([]);
    for (const [requestId, path] of [["1", "blocked"], ["2", "mocked"], ["3", "other"], ["4", "mod"]] as const) {
      fake.emit("Fetch.requestPaused", { requestId, request: { url: `https://x.test/${path}`, headers: { Accept: "*/*" } } }, "s");
    }
    expect(fake.methods("s")).toEqual(["Fetch.failRequest", "Fetch.fulfillRequest", "Fetch.continueRequest", "Fetch.continueRequest"]);
    expect(fake.calls.find((c) => c.method === "Fetch.fulfillRequest")?.params.responseCode).toBe(404);
    expect(fake.calls.at(-1)!.params.headers).toEqual([{ name: "Accept", value: "*/*" }, { name: "x-a", value: "1" }]);
    i.setRules([]);
    expect(h.log).toEqual(["enable Fetch", "release Fetch"]);
  });

  test("Fetch is on only while an enabled rule exists, never directly", () => {
    const fake = createFakeClient();
    const h = hooks();
    const i = createInterceptor(fake.session("s"), [{ id: "a", enabled: false, pattern: "/x", action: "block" }], h.opts);
    expect(h.log).toEqual([]);
    i.setRules([{ id: "a", enabled: true, pattern: "/x", action: "block" }]);
    i.setRules([{ id: "a", enabled: true, pattern: "/y", action: "block" }]);
    expect(h.log).toEqual(["enable Fetch"]);
    i.dispose();
    expect(h.log).toEqual(["enable Fetch", "release Fetch"]);
    expect(fake.methods().some((m) => m.startsWith("Fetch.") && m.endsWith("able"))).toBe(false);
  });

  test("two tabs share the Fetch refcount of one session through the manager", async () => {
    const fake = createFakeClient();
    const mgr = createSessionManager(fake);
    const mk = () => createInterceptor(fake.session("s"), [{ id: "a", enabled: true, pattern: "/x", action: "block" }], { enable: (d) => mgr.enable("s", d), release: (d) => mgr.release("s", d) });
    const a = mk();
    const b = mk();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.methods("s").filter((m) => m === "Fetch.enable")).toHaveLength(1);
    a.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.methods("s")).not.toContain("Fetch.disable");
    b.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.methods("s").filter((m) => m === "Fetch.disable")).toHaveLength(1);
  });
});
