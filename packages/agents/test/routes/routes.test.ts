import { describe, expect, test } from "bun:test";
import { buildConfigSchema, defaultsOf, parseConfig } from "@kedalion/contract";
import {
  agentsRoutes,
  agentsSettings,
  agentsTopics,
  resolveThresholds,
  type AgentsService,
} from "../../src/ext/g15";

function fake() {
  const calls: { kind: string; name: string; input: unknown }[] = [];
  const service: AgentsService = {
    sessions: () => [],
    async action(name, input) {
      calls.push({ kind: "action", name, input });
      return { ok: true };
    },
    async *stream(name, input) {
      calls.push({ kind: "stream", name, input });
      yield { sessionId: "a", snippet: "x" };
      yield { sessionId: "b", snippet: "y" };
    },
  };
  return { calls, service };
}

describe("settings", () => {
  const schema = buildConfigSchema(agentsSettings());

  test("defaults", () => {
    const d = defaultsOf(schema) as any;
    expect(d.agents.softCap).toBe(12);
    expect(d.agents.hooks.onDone).toBe("");
    expect(d.agents.claudeArgs).toEqual([]);
    expect(d.agents.accounts.shareProjects).toBe(true);
    expect(d.usage.fiveHour).toEqual({ warn: 50, crit: 80 });
    expect(d.usage.currency).toBe("EUR");
    expect(d.usage.fallbackRate).toBeNull();
  });

  test("nested keys parse and unknown keys fail with a path", () => {
    const ok = parseConfig({ agents: { hooks: { onDone: "x" }, accounts: { showOwner: true } } }, schema);
    expect(ok.ok && (ok.value as any).agents.hooks.onDone).toBe("x");
    const bad = parseConfig({ agents: { hooks: { onNope: "x" } } }, schema);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.path).toBe("agents.hooks.onNope");
  });

  test("out-of-range numbers clamp", () => {
    const r = parseConfig(
      { agents: { softCap: 500, maxSessionsPerProject: 0, trashRetentionDays: 99999 }, usage: { context: { warn: -5, crit: 140 } } },
      schema,
    );
    expect(r.ok).toBe(true);
    const v = (r as any).value;
    expect(v.agents.softCap).toBe(100);
    expect(v.agents.maxSessionsPerProject).toBe(1);
    expect(v.agents.trashRetentionDays).toBe(3650);
    expect(v.usage.context).toEqual({ warn: 0, crit: 100 });
  });

  test("claudeArgs limits", () => {
    expect(parseConfig({ agents: { claudeArgs: Array(51).fill("a") } }, schema).ok).toBe(false);
    expect(parseConfig({ agents: { claudeArgs: ["a".repeat(301)] } }, schema).ok).toBe(false);
  });

  test("fallbackRate must be positive or empty", () => {
    expect(parseConfig({ usage: { fallbackRate: 0 } }, schema).ok).toBe(false);
    expect(parseConfig({ usage: { fallbackRate: 5.2 } }, schema).ok).toBe(true);
  });

  test("crit not above warn falls back to the default pair", () => {
    expect(resolveThresholds("fiveHour", { warn: 60, crit: 60 })).toEqual({ warn: 50, crit: 80 });
    expect(resolveThresholds("context", { warn: 30, crit: 10 })).toEqual({ warn: 20, crit: 50 });
    expect(resolveThresholds("sevenDay", { warn: 10, crit: 20 })).toEqual({ warn: 10, crit: 20 });
  });
});

describe("topics", () => {
  test("names and the param topic", () => {
    const t = agentsTopics();
    expect(t.map((x) => x.name).sort()).toEqual(
      [
        "agents.accountPrefs",
        "agents.git",
        "agents.sessions",
        "agents.status",
        "agents.tail",
        "agents.trace",
        "agents.usage",
        "launch.ended",
      ].sort(),
    );
    expect(t.find((x) => x.name === "agents.trace")!.param).toBe(true);
    expect(t.filter((x) => x.param)).toHaveLength(1);
    const ended = t.find((x) => x.name === "launch.ended")!;
    expect(ended.payload.safeParse({ launchId: "l", reason: "crash" }).success).toBe(true);
    expect(ended.payload.safeParse({ launchId: "l" }).success).toBe(false);
  });
});

describe("routes", () => {
  const expected = [
    "prepare", "session.stop", "session.close", "session.restart", "session.takeover", "session.delete",
    "trash.list", "trash.restore", "trash.empty", "seen", "unread", "shown", "preview", "lastResponse",
    "sessionState.patch", "accounts.list", "accounts.setActive", "accounts.prefs.get", "accounts.prefs.put",
    "accounts.add", "accounts.edit", "accounts.delete", "statusline.status", "statusline.install",
    "statusline.uninstall", "statusline.prompt", "statusline.decline", "budget.list", "budget.put", "budget.delete", "calibration.put",
    "calibration.clear", "otherUsage.put", "otherUsage.clear", "search", "skills", "trace", "trace.agent",
    "trace.files", "trace.shot", "projects.list", "projects.add", "projects.remove", "projects.suggestions", "tree.get",
    "tree.patch",
  ].map((n) => `agents.${n}`);

  test("every id registered once", () => {
    const ids = agentsRoutes(() => fake().service).map((r) => r.def.id);
    expect([...ids].sort()).toEqual([...expected].sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("handlers call the service with the route name", async () => {
    const { calls, service } = fake();
    const routes = agentsRoutes(() => service);
    const ac = new AbortController();
    const by = (id: string) => routes.find((r) => r.def.id === id)!;
    await by("agents.session.stop").handler({ sessionId: "s1" }, { signal: ac.signal, req: new Request("http://x") });
    expect(calls[0]).toEqual({ kind: "action", name: "session.stop", input: { sessionId: "s1" } });
  });

  test("bad input is rejected", () => {
    const routes = agentsRoutes(() => fake().service);
    const by = (id: string) => routes.find((r) => r.def.id === id)!.def.input;
    expect(by("agents.session.stop").safeParse({}).success).toBe(false);
    expect(by("agents.session.stop").safeParse({ sessionId: "a", extra: 1 }).success).toBe(false);
    expect(by("agents.trace.agent").safeParse({ sessionId: "a", agentId: "../x" }).success).toBe(false);
    expect(by("agents.trace.agent").safeParse({ sessionId: "a", agentId: "ab-1" }).success).toBe(true);
    expect(by("agents.session.delete").safeParse({}).success).toBe(false);
    expect(by("agents.session.delete").safeParse({ ids: ["a"] }).success).toBe(true);
    expect(by("agents.tree.patch").safeParse({ op: "nope" }).success).toBe(false);
    expect(by("agents.tree.patch").safeParse({ op: "sort", value: "recent" }).success).toBe(true);
    expect(by("agents.accounts.prefs.put").safeParse({ a: { planKind: "x" } }).success).toBe(false);
    expect(by("agents.shown").safeParse({ sessionId: null }).success).toBe(true);
  });

  test("search is a stream route that yields lines", async () => {
    const { calls, service } = fake();
    const search = agentsRoutes(() => service).find((r) => r.def.id === "agents.search")!;
    expect(search.def.stream).toBeDefined();
    const ac = new AbortController();
    const lines: unknown[] = [];
    for await (const l of search.handler({ q: "x" }, { signal: ac.signal, req: new Request("http://x") }) as AsyncIterable<unknown>) {
      lines.push(l);
    }
    expect(lines).toEqual([
      { sessionId: "a", snippet: "x" },
      { sessionId: "b", snippet: "y" },
    ]);
    expect(calls[0]).toEqual({ kind: "stream", name: "search", input: { q: "x" } });
    expect(search.def.input.safeParse({}).success).toBe(false);
  });
});
