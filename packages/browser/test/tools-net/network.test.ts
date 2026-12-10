import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNetworkTools, dropNetworkMarks, networkLine } from "../../src/ext/g13";
import { setBrowserService } from "../../src/holder";
import { ctx, deps, entry, fakeNetwork, fakeService, textOf } from "./fakes";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "g13-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  setBrowserService(undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tools = () => createNetworkTools(deps);
const run = async (name: string, args: object = {}) => {
  const t = tools().find((x) => x.name === name)!;
  return t.handler(ctx, args);
};
const fail = async (name: string, args: object) => {
  try {
    await run(name, args);
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error("expected an error");
};

describe("networkLine", () => {
  test("status, failure, cache, frame, timing, pending and rpc", () => {
    expect(networkLine(entry(3, { timing: 120.4 }))).toBe("#3 GET 200 xhr https://app.example.com/api/3  120ms");
    expect(networkLine(entry(4, { status: undefined, failed: "net::ERR_FAILED", done: true }))).toBe("#4 GET FAILED xhr https://app.example.com/api/4  (net::ERR_FAILED)");
    expect(networkLine(entry(5, { fromCache: true }))).toContain("  (cache)");
    expect(networkLine(entry(6, { status: undefined, done: false, startedAt: 1000 }), { now: 4400 })).toBe("#6 GET ... xhr https://app.example.com/api/6  pending 3s");
    expect(networkLine(entry(7), { ops: "IDACall: Svc.run +2" })).toEndWith("  / IDACall: Svc.run +2");
    expect(networkLine(entry(8, { url: "https://a.test/p?q=1&long=" + "x".repeat(60) }), { compact: true })).toBe("#8 GET 200 xhr /p?q=1&long=...");
  });
});

describe("browser_network", () => {
  const items = [
    entry(1, { url: "https://app.example.com/app.js", type: "script" }),
    entry(2, { url: "https://app.example.com/api/a", method: "POST" }),
    entry(3, { url: "https://app.example.com/api/b", status: 500 }),
    entry(4, { url: "https://app.example.com/api/c", method: "OPTIONS" }),
    entry(5, { url: "https://app.example.com/api/d", status: undefined, failed: "net::ERR_X" }),
  ];
  const install = (extra: Parameters<typeof fakeNetwork>[1] = {}, rec: Parameters<typeof fakeNetwork>[2] = {}) => {
    const { log } = fakeNetwork(items, extra, rec);
    setBrowserService(fakeService({ log }).svc);
  };

  test("lists oldest first with filters", async () => {
    install();
    const all = textOf(await run("browser_network"));
    expect(all.split("\n")).toHaveLength(5);
    expect(all.startsWith("#1 GET 200 script")).toBe(true);
    expect(textOf(await run("browser_network", { failedOnly: true })).split("\n")).toHaveLength(2);
    expect(textOf(await run("browser_network", { method: "post" }))).toContain("#2 POST");
    expect(textOf(await run("browser_network", { url: "api/b" }))).toContain("500");
  });

  test("compact hides static and preflight requests", async () => {
    install();
    const out = textOf(await run("browser_network", { compact: true }));
    expect(out).not.toContain("app.js");
    expect(out).not.toContain("OPTIONS");
    expect(out).toContain("(2 static or preflight requests hidden by compact)");
  });

  test("empty and paging", async () => {
    install();
    expect(textOf(await run("browser_network", { url: "nothing" }))).toBe("No matching requests.");
    const page = textOf(await run("browser_network", { limit: 2 }));
    expect(page).toContain("... 3 more (5 matching); pass offset=2");
  });

  test("body matches the decoded request and the recorded response", async () => {
    install({}, { 2: { postData: "needle=1" }, 3: { body: '{"hello":"World"}' } });
    expect(textOf(await run("browser_network", { body: "needle" }))).toContain("#2");
    const r = textOf(await run("browser_network", { body: "world" }));
    expect(r).toContain("#3");
    expect(r).not.toContain("#2");
  });

  test("marks are per caller and name, unknown mark is not_found", async () => {
    install();
    expect(await run("browser_network_mark", { name: "m" })).toBe("Mark m set after request #5.");
    const e = await fail("browser_network", { sinceMark: "x" });
    expect(e.code).toBe("not_found");
    expect(e.message).toBe("No network mark named x. Create it with browser_network_mark.");
    expect(textOf(await run("browser_network", { sinceMark: "m" }))).toBe("No matching requests.");
    dropNetworkMarks("L1");
    expect((await fail("browser_network", { sinceMark: "m" })).code).toBe("not_found");
  });

  test("pendingOver shows only slow pending requests", async () => {
    const { log } = fakeNetwork([entry(1, { done: false, status: undefined, startedAt: deps.now() - 9000 }), entry(2, { done: false, status: undefined, startedAt: deps.now() - 100 })]);
    setBrowserService(fakeService({ log }).svc);
    const out = textOf(await run("browser_network", { pendingOver: 1000 }));
    expect(out).toContain("#1");
    expect(out).toContain("pending 9s");
    expect(out).not.toContain("#2");
  });
});

describe("browser_network_detail", () => {
  const detail = {
    requestHeaders: { Authorization: "Bearer abcdef", "User-Agent": "x", "Sec-Fetch-Mode": "cors", "X-Custom": "1", "Content-Type": "application/json" },
    responseHeaders: { "Set-Cookie": "a=b", Server: "s" },
    postData: '{"q":1}',
    body: '{"items":[{"id":7}],"name":"n"}',
    mime: "application/json",
  };
  const install = (home = ".") => {
    const { log } = fakeNetwork([entry(1)], { 1: detail });
    setBrowserService(fakeService({ log, home }).svc);
  };

  test("hides credentials and counts boilerplate headers", async () => {
    install();
    const out = textOf(await run("browser_network_detail", { id: 1 }));
    expect(out).toContain("Authorization: [hidden, 13 chars]");
    expect(out).toContain("Set-Cookie: [hidden, 3 chars]");
    expect(out).toContain("X-Custom: 1");
    expect(out).toContain("(2 browser boilerplate headers hidden; allHeaders=true shows them)");
    expect(out).not.toContain("Bearer");
    expect(textOf(await run("browser_network_detail", { id: 1, allHeaders: true }))).toContain("User-Agent: x");
    expect(out).toContain("Request body (decoded):");
    expect(out).toContain("Response body:");
  });

  test("select, slice and grep of the response body", async () => {
    install();
    expect(textOf(await run("browser_network_detail", { id: 1, headers: false, select: "$.items[0].id" }))).toContain("Response body at $.items[0].id:\n7");
    expect(textOf(await run("browser_network_detail", { id: 1, headers: false, select: "$.nope" }))).toContain("(no value at $.nope)");
    const sliced = textOf(await run("browser_network_detail", { id: 1, headers: false, decoded: false, bodyLimit: 100 }));
    expect(sliced).toContain("Request body:\n");
    const grep = textOf(await run("browser_network_detail", { id: 1, headers: false, grep: "name" }));
    expect(grep).toContain('lines matching "name"');
  });

  test("select on a body that is not JSON", async () => {
    const { log } = fakeNetwork([entry(1)], { 1: { requestHeaders: {}, responseHeaders: {}, body: "plain", mime: "text/plain" } });
    setBrowserService(fakeService({ log }).svc);
    expect(textOf(await run("browser_network_detail", { id: 1, headers: false, select: "$.a" }))).toContain("(body is not valid JSON; select ignored)");
  });

  test("unknown id", async () => {
    install();
    const e = await fail("browser_network_detail", { id: 99 });
    expect(e.code).toBe("not_found");
    expect(e.message).toBe("No request with id 99");
  });

  test("saveBody writes a file under traces/bodies", async () => {
    const home = tmp();
    install(home);
    const out = textOf(await run("browser_network_detail", { id: 1, saveBody: true }));
    const dir = join(home, "traces", "bodies");
    const files = readdirSync(dir);
    expect(files).toEqual(["2026-12-10-09-08-07-t1-1"]);
    expect(out).toBe(`Saved response body of #1 (application/json, ${statSync(join(dir, files[0]!)).size} bytes) to ${join(dir, files[0]!)}`);
    expect(readFileSync(join(dir, files[0]!), "utf8")).toBe(detail.body);
  });

  test("binary body is not shown", async () => {
    const { log } = fakeNetwork([entry(1)], { 1: { requestHeaders: {}, responseHeaders: {}, body: "AAAA", base64: true, mime: "image/png", bodyBytes: 3 } });
    setBrowserService(fakeService({ log }).svc);
    expect(textOf(await run("browser_network_detail", { id: 1, headers: false }))).toBe("Response body: binary image/png, 3 bytes; not shown, pass saveBody=true to write it to a file");
  });
});

describe("preserve and HAR", () => {
  test("browser_preserve_logs sets both logs", async () => {
    const { log } = fakeNetwork([]);
    const fs = fakeService({ log });
    setBrowserService(fs.svc);
    expect(await run("browser_preserve_logs", { on: true })).toBe("Logs are kept on navigation.");
    expect(log.preserve).toBe(true);
    expect(fs.consoleLog.preserve).toBe(true);
    expect(await run("browser_preserve_logs", { on: false })).toBe("Logs are cleared on navigation.");
    expect(log.preserve).toBe(false);
  });

  test("browser_export_har writes into the downloads folder", async () => {
    const downloads = tmp();
    const { log } = fakeNetwork([entry(1), entry(2)], {
      1: { requestHeaders: {}, responseHeaders: {} },
      2: { requestHeaders: {}, responseHeaders: {}, body: "x", mime: "text/plain" },
    });
    setBrowserService(fakeService({ log, downloads }).svc);
    const out = await run("browser_export_har");
    const path = join(downloads, "kedalion-app.example.com-20261210-090807.har");
    expect(out).toBe(`Saved 2 requests to ${path}`);
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).log.entries).toHaveLength(2);
    expect(await run("browser_export_har")).toContain("(2).har");
  });
});

describe("tool metadata", () => {
  test("names and readOnlyHint", () => {
    const meta = Object.fromEntries(tools().map((t) => [t.name, t.annotations.readOnlyHint]));
    expect(meta).toEqual({
      browser_network: true,
      browser_network_detail: false,
      browser_network_mark: false,
      browser_preserve_logs: false,
      browser_export_har: false,
      browser_intercept: false,
    });
  });
});
