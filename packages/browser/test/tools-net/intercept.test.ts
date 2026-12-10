import { afterEach, describe, expect, test } from "bun:test";
import { MAX_RULES, createNetworkTools, ruleLine } from "../../src/ext/g13";
import { setBrowserService } from "../../src/holder";
import { ctx, deps, fakeService, textOf } from "./fakes";

afterEach(() => setBrowserService(undefined));

const tool = () => createNetworkTools(deps).find((t) => t.name === "browser_intercept")!;
const run = async (args: object) => tool().handler(ctx, args);
const fail = async (args: object) => {
  try {
    await run(args);
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error("expected an error");
};

describe("browser_intercept", () => {
  test("list, add, remove, clear texts", async () => {
    const fs = fakeService();
    setBrowserService(fs.svc);
    expect(await run({ action: "list" })).toBe("No rules.");
    const added = textOf(await run({ action: "add", pattern: "/api/*", mode: "mock", status: 404, body: "x".repeat(100), delayMs: 999999, headers: { "X-A": "b" } }));
    const rule = fs.getRules()[0]!;
    expect(rule.delayMs).toBe(60000);
    expect(rule.action).toBe("mock");
    expect(rule.id).toMatch(/^r[0-9a-z]+0$/);
    expect(added).toBe(`Rule added: ${ruleLine(rule)}`);
    expect(added).toContain(`-> 404 application/json ${"x".repeat(80)}  delay 60000ms  headers X-A: b  hits 0`);
    expect(added).not.toContain("x".repeat(81));
    expect(textOf(await run({ action: "list" }))).toBe(ruleLine(rule));
    expect(await run({ action: "remove", id: rule.id })).toBe(`Rule ${rule.id} removed.`);
    await run({ action: "add", pattern: "a" });
    expect(await run({ action: "clear" })).toBe("Rules cleared.");
    expect(fs.getRules()).toEqual([]);
  });

  test("block is the default, status clamps, modify keeps headers", async () => {
    const fs = fakeService();
    setBrowserService(fs.svc);
    await run({ action: "add", pattern: "ads" });
    await run({ action: "add", pattern: "m", mode: "mock", status: 9999 });
    await run({ action: "add", pattern: "h", mode: "modify", headers: { "X-T": "1" } });
    const [b, m, h] = fs.getRules();
    expect(b).toMatchObject({ action: "block", enabled: true });
    expect(m!.status).toBe(599);
    expect(h).toMatchObject({ action: "modify", headers: { "X-T": "1" } });
  });

  test("errors", async () => {
    const fs = fakeService();
    setBrowserService(fs.svc);
    expect((await fail({ action: "add" })).code).toBe("invalid_args");
    const e = await fail({ action: "remove", id: "nope" });
    expect(e.code).toBe("invalid_args");
    expect(e.message).toBe("Pass the id of an existing rule (see list).");
    for (let i = 0; i < MAX_RULES; i++) await run({ action: "add", pattern: `p${i}` });
    const limit = await fail({ action: "add", pattern: "one more" });
    expect(limit.code).toBe("invalid_args");
    expect(limit.message).toBe("At most 50 rules.");
    expect(fs.getRules()).toHaveLength(MAX_RULES);
  });

  test("profile warning on changes", async () => {
    setBrowserService(fakeService({ warning: "Warning: affects the whole browser profile; other sessions with tabs: A" }).svc);
    expect(await run({ action: "clear" })).toBe("Rules cleared.\nWarning: affects the whole browser profile; other sessions with tabs: A");
    expect(await run({ action: "list" })).toBe("No rules.");
  });
});
