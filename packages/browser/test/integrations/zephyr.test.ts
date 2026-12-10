import { afterEach, describe, expect, test } from "bun:test";
import { createIntegrationTools } from "../../src/ext/g14";
import { setBrowserService } from "../../src/holder";
import type { BrowserService } from "../../src/types";
import { ctxOf, deps, rec } from "../tools-page/fake";

const API = "https://zephyr.example.test/backend/rest/tests/2.0/testrun/PROJ-R1?fields=x";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Setup {
  entries?: { id: number; method: string; url: string }[];
  headers?: Record<string, string>;
  tabUrl?: string;
  config?: Record<string, unknown>;
}

function setup(o: Setup = {}) {
  const tabs = [rec({ id: "t1", url: o.tabUrl ?? "https://jira.example.test/testPlayer/PROJ-R1", owner: "L1" })];
  const svc = {
    async ready() {},
    resolveTab: () => tabs[0],
    list: () => tabs,
    events: () => ({
      console: {},
      network: {
        entries: () => o.entries ?? [{ id: 1, method: "OPTIONS", url: API }, { id: 2, method: "GET", url: API }],
        detail: async () => ({ requestHeaders: o.headers ?? { Authorization: "Bearer tok", "jira-project-id": "42", Origin: "https://jira.example.test", Referer: "https://jira.example.test/x", Cookie: "secret" }, responseHeaders: {} }),
      },
      bytes: () => 0,
    }),
  };
  setBrowserService(svc as unknown as BrowserService);
  const config = o.config ?? { integrations: { zephyr: { apiUrlPattern: "https://zephyr.example.test/*" } } };
  const tool = createIntegrationTools(() => config, deps()).find((t) => t.name === "zephyr_cycle")!;
  const run = async (args: Record<string, unknown>) => {
    const r = (await tool.handler(ctxOf("L1"), tool.input.parse(args))) as string | { text: string };
    return typeof r === "string" ? r : r.text;
  };
  return { run };
}

const items = [
  { id: 100, index: 0, $lastTestResult: { testResultStatusId: 1, executionDate: "2026-02-03T10:00:00Z", testCase: { key: "PROJ-T1", name: "Checkout flow - pay by card", objective: "<p>Pay</p>", precondition: "<p>Cart</p>" } } },
  { id: 101, index: 1, $lastTestResult: { testResultStatusId: 2, testCase: { key: "PROJ-T2", name: "Checkout flow - pay by cash" } } },
];

function fakeApi(seen: { url: string; headers: Record<string, string> }[] = []) {
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    seen.push({ url, headers: init?.headers ?? {} });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (url.includes("/testrun/PROJ-R1?")) return json({ id: 7, key: "PROJ-R1", name: "Release", projectId: 3 });
    if (url.includes("/testrunitems")) return json({ testRunItems: items, total: 2 });
    if (url.includes("/testresultstatus")) return json([{ id: 1, name: "Pass" }, { id: 2, name: "Fail" }]);
    if (url.includes("/testresults")) {
      return json([{ testResultStatusId: 1, executionDate: "2026-02-03", comment: "<p>ok</p>", testScriptResults: [{ index: 0, description: "<p>Open</p>", expectedResult: "Opens", testData: "d", testResultStatusId: 1 }] }]);
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  return seen;
}

describe("zephyr_cycle", () => {
  test("no pattern or no matching request: login_required", async () => {
    await expect(setup({ config: {} }).run({})).rejects.toThrow("No Zephyr session found.");
    await expect(setup({ entries: [] }).run({})).rejects.toThrow("No Zephyr session found. Open a Zephyr page");
    await expect(setup({ entries: [{ id: 1, method: "GET", url: "https://zephyr.example.test/other" }] }).run({})).rejects.toThrow("No Zephyr session found.");
  });

  test("invalid cycle", async () => {
    await expect(setup({ tabUrl: "https://jira.example.test/browse/PROJ-1" }).run({})).rejects.toThrow("Pass cycle (e.g. PROJ-R1), or make the tab show a Zephyr test player.");
    await expect(setup().run({ cycle: "nope" })).rejects.toThrow("Pass cycle");
  });

  test("replays the headers and lists with prefix and counts", async () => {
    const seen = fakeApi();
    const out = await setup().run({});
    expect(out).toContain("PROJ-R1 Release\n2 test cases (1 Pass, 1 Fail)");
    expect(out).toContain('Common name prefix: "Checkout flow - pay by"');
    expect(out).toContain("1. PROJ-T1 card - Pass (2026-02-03)");
    expect(out).toContain("2. PROJ-T2 cash - Fail");
    expect(seen[0]?.url.startsWith("https://zephyr.example.test/backend/rest/tests/2.0/testrun/PROJ-R1")).toBe(true);
    expect(seen[0]?.headers).toEqual({ authorization: "Bearer tok", accept: "application/json", "jira-project-id": "42", origin: "https://jira.example.test", referer: "https://jira.example.test/x" });
    expect(out).not.toContain("Bearer");
  });

  test("status filter", async () => {
    fakeApi();
    const out = await setup().run({ cycle: "PROJ-R1", status: "fail" });
    expect(out).toContain("; 1 with status fail");
    expect(out).toContain("2. PROJ-T2");
    expect(out).not.toContain("1. PROJ-T1");
  });

  test("item text and unknown item", async () => {
    fakeApi();
    const out = await setup().run({ item: "PROJ-T1" });
    expect(out).toContain("PROJ-R1 #1 PROJ-T1 Checkout flow - pay by card");
    expect(out).toContain("Status: Pass, executed 2026-02-03");
    expect(out).toContain("Objective: Pay");
    expect(out).toContain("Precondition: Cart");
    expect(out).toContain("Comment: ok");
    expect(out).toContain("Step 1 [Pass]: Open\n  Data: d\n  Expected: Opens");
    await expect(setup().run({ item: "zzz" })).rejects.toThrow('No test case "zzz" in PROJ-R1. Use a number 1-2, a test case key or a run item id.');
  });

  test("401 means the token expired", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    await expect(setup().run({})).rejects.toThrow("Zephyr answered 401 for /testrun/PROJ-R1 (the token expired: reload the Zephyr page in the browser)");
  });
});
