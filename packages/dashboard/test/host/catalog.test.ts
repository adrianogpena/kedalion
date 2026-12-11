import { afterEach, describe, expect, test } from "bun:test";
import { setBaselineMode } from "@kedalion/collectors";
import { dashboardKinds, dashboardSources, setDashboardDeps } from "../../src/ext/g19";
import { normaliseOptions, optionIds, optionSources } from "../../src/host/catalog";
import { createEnv, json, processResult, type Env } from "../module/env";

const envs: Env[] = [];
afterEach(async () => {
  for (const e of envs.splice(0)) await e.quit().catch(() => {});
  setDashboardDeps({});
  setBaselineMode("clean");
});

describe("dashboard.kinds", () => {
  test("replies with the catalog in order, as plain JSON", async () => {
    const env = createEnv();
    envs.push(env);
    await env.start();
    const reply = await env.call<{ kinds: unknown[] }>("dashboard.kinds", {});
    expect(reply.kinds).toEqual(JSON.parse(JSON.stringify(dashboardKinds())));
    expect(reply.kinds.map((k) => (k as { id: string }).id)).toEqual(dashboardKinds().map((k) => k.id));
    expect(JSON.parse(JSON.stringify(reply))).toEqual(reply);
  });
});

describe("dashboard.options", () => {
  test("every options id of the kinds maps to a source", () => {
    const ids = optionIds(dashboardKinds());
    expect(ids.length).toBeGreaterThan(0);
    const map = optionSources(dashboardKinds(), dashboardSources());
    for (const id of ids) expect(map.has(id), id).toBe(true);
  });

  test("an unknown id is rejected as invalid", async () => {
    const env = createEnv();
    envs.push(env);
    await env.start();
    await expect(env.call("dashboard.options", { id: "nope" })).rejects.toMatchObject({ kind: "invalid" });
  });

  test("a mapped source returns value/label pairs", async () => {
    const fetchFn = (async (input: unknown) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("user/repos") ? json([{ full_name: "o/r" }, { full_name: "o/s" }]) : json([]);
    }) as unknown as typeof fetch;
    const run = (async () => processResult("ghtoken\n")) as never;
    const env = createEnv({ fetch: fetchFn, run });
    envs.push(env);
    await env.start();
    await env.call("dashboard.connections.save", { type: "github", name: "GH", token: "tok" });
    const reply = await env.call<{ options: unknown[] }>("dashboard.options", { id: "github-repos" });
    expect(reply.options).toEqual([
      { value: "o/r", label: "o/r" },
      { value: "o/s", label: "o/s" },
    ]);
  });

  test("normalises strings, numbers and junk", () => {
    expect(normaliseOptions(["a", { value: 3, label: "Three" }, { value: "b" }, 7, null])).toEqual([
      { value: "a", label: "a" },
      { value: "3", label: "Three" },
      { value: "b", label: "b" },
    ]);
    expect(normaliseOptions(undefined)).toEqual([]);
  });
});
