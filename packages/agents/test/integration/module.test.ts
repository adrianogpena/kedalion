import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { SessionInfo } from "@kedalion/terminal";
import { agentsModule } from "../../src/module";
import { agentsRuntimeOptions, fxTopic } from "../../src/ext/g16";
import { AGENTS_TOPIC_NAMES } from "../../src/ext/g15";
import { fakeIndexer, makeEnv, waitFor, writePid, writeTranscript, type Env } from "./helpers";

const signal = new AbortController().signal;
const claudeCommand = {
  argv: async () => ["claude"],
  extraArgs: () => [],
  available: async () => true,
  invalidate() {},
  peek: () => ({ argv: ["claude"], available: true }),
};

function startOptions(env: Env, extra: Record<string, unknown> = {}) {
  const fake = fakeIndexer(env.mctx);
  for (const k of Object.keys(agentsRuntimeOptions)) delete (agentsRuntimeOptions as Record<string, unknown>)[k];
  Object.assign(agentsRuntimeOptions, {
    userHome: env.userHome,
    indexer: fake.indexer,
    isApproved: () => false,
    claudeCommand,
    git: { status: async () => ({ files: [] }) },
    ...extra,
  });
  return fake;
}

const call = (id: string, body: unknown = {}) => {
  const impl = agentsModule.routes.find((r) => r.def.id === id);
  if (!impl) throw new Error(`no route ${id}`);
  return Promise.resolve(impl.handler(body, { signal, req: undefined as never })) as Promise<any>;
};

const published = (env: Env, topic: string) => env.mctx.published.filter((p) => p.name === topic).map((p) => p.data as any);

let started = false;
afterEach(async () => {
  if (started) await agentsModule.onQuit?.();
  started = false;
});

async function boot(env: Env, extra: Record<string, unknown> = {}) {
  const fake = startOptions(env, extra);
  await agentsModule.start!(env.mctx);
  started = true;
  return fake;
}

describe("agents module", () => {
  test("declares the routes, topics and settings", () => {
    expect(agentsModule.id).toBe("agents");
    expect(agentsModule.topics.map((t) => t.name)).toEqual([...AGENTS_TOPIC_NAMES]);
    expect(Object.keys(agentsModule.settings).sort()).toEqual(["agents", "usage"]);
    expect(agentsModule.routes.some((r) => r.def.id === "agents.trace.files")).toBe(true);
    expect(agentsModule.launchers.length).toBe(1);
  });

  test("lists sessions of a registered project from the cache", async () => {
    const env = makeEnv();
    writeTranscript(env, "s1", "hello world");
    writeTranscript(env, "s-out", "elsewhere", join(env.project, "..", "other"));
    await boot(env);
    expect(published(env, "agents.sessions").at(-1) ?? []).toEqual([]);
    expect(await call("agents.projects.add", { path: env.project })).toMatchObject({ ok: true });
    await waitFor(() => (published(env, "agents.sessions").at(-1) ?? []).length === 1);
    const rows = published(env, "agents.sessions").at(-1);
    expect(rows[0]).toMatchObject({ id: "s1", account: ".claude", displayName: "hello world", status: "stopped", live: false, external: false, gitBranch: "main", launchId: null });
    expect(rows.map((r: any) => r.id)).not.toContain("s-out");
  });

  test("status-only changes publish agents.status, other changes the full list; hooks and toasts follow transitions", async () => {
    const env = makeEnv({ agents: { hooks: { onRunning: "echo hi" } } });
    writeTranscript(env, "s1", "hello world");
    await boot(env);
    await call("agents.projects.add", { path: env.project });
    await waitFor(() => (published(env, "agents.sessions").at(-1) ?? []).length === 1);

    writePid(env, process.pid, "s1", "busy");
    await call("agents.projects.list");
    const full = published(env, "agents.sessions").at(-1);
    expect(full[0]).toMatchObject({ id: "s1", status: "running", live: true, external: true });
    const toasts = () => env.mctx.notifier.log();
    expect(toasts().some((t) => t.title === "Hook not approved" && !t.muted)).toBe(true);

    const before = published(env, "agents.sessions").length;
    writePid(env, process.pid, "s1", "waiting");
    await call("agents.projects.list");
    expect(published(env, "agents.sessions").length).toBe(before);
    expect(published(env, "agents.status").at(-1)).toEqual({ s1: "needs-you" });
    const toast = toasts().find((t) => t.title.startsWith("Needs you"));
    expect(toast).toMatchObject({ title: "Needs you: proj", body: "hello world", url: "kedalion://session?id=s1", view: "agents" });

    await call("agents.shown", { sessionId: "s1" });
    writePid(env, process.pid, "s1", "busy");
    await call("agents.projects.list");
    writePid(env, process.pid, "s1", "waiting");
    await call("agents.projects.list");
    expect(toasts().filter((t) => t.title.startsWith("Needs you")).length).toBe(1);
  });

  test("a rate pushed on the fx topic of the display currency is stored", async () => {
    const env = makeEnv();
    await boot(env);
    await env.mctx.config.patch({ usage: { currency: "EUR" } });
    env.mctx.topics.publish(fxTopic("EUR"), { base: "USD", quote: "EUR", dates: ["2026-12-09", "2026-12-10"], values: [0.9, 0.91] });
    expect(env.mctx.db.all("SELECT pair, value, live FROM fx_updates")).toEqual([{ pair: "USD/EUR", value: 0.91, live: 0 }]);
  });

  test("trace, last response and the slim file status come from the transcript", async () => {
    const env = makeEnv();
    writeTranscript(env, "s1", "hello world");
    await boot(env);
    await call("agents.projects.add", { path: env.project });
    await waitFor(() => (published(env, "agents.sessions").at(-1) ?? []).length === 1);
    const trace = await call("agents.trace", { sessionId: "s1" });
    expect(trace.steps.length).toBeGreaterThan(0);
    expect(await call("agents.lastResponse", { sessionId: "s1" })).toEqual({ text: "done" });
    expect(await call("agents.trace.files", { sessionId: "s1" })).toEqual({ status: {}, disk: {} });
    expect(await call("agents.trace", { sessionId: "nope" })).toEqual({ ok: false, error: "unknownSession" });
  });

  test("a launch binds by pid, counts in the quit guard and ends with launch.ended when its pty exits", async () => {
    const env = makeEnv();
    writeTranscript(env, "s1", "hello world");
    const exitListeners: ((info: SessionInfo, code: number | null) => void)[] = [];
    const info = (launchId: string, exited?: number | null): SessionInfo =>
      ({ id: "t1", label: "Claude", launcher: "claude", meta: { agentSession: "s1", account: ".claude", launchId }, exited }) as unknown as SessionInfo;
    let current: SessionInfo[] = [];
    const sessions = { list: () => current, onExit: (cb: any) => (exitListeners.push(cb), () => {}), close: () => {} } as never;
    await boot(env, { sessions: () => sessions });
    await call("agents.projects.add", { path: env.project });
    await waitFor(() => (published(env, "agents.sessions").at(-1) ?? []).length === 1);

    const prep = await call("agents.prepare", { account: ".claude", sessionId: "s1" });
    expect(prep).toMatchObject({ ok: true, sessionId: "s1", cwd: env.project, launcher: { kind: "claude", args: { account: ".claude", resume: true } } });
    const argv = agentsModule.launchers[0] && (agentsModule.launchers[0] as any).launcher.command(prep.launcher.args, { shell: [] });
    expect(argv).toEqual(["claude", "--resume", "s1"]);
    expect(env.mctx.ctx.stores.launches?.cwdOf(prep.launchId)).toBe(env.project);
    current = [info(prep.launchId)];

    writePid(env, process.pid, "s1", "busy");
    await call("agents.projects.list");
    const row = published(env, "agents.sessions").at(-1).find((r: any) => r.id === "s1");
    expect(row).toMatchObject({ status: "running", launchId: prep.launchId, external: false, live: true });
    expect(agentsModule.quitGuard?.()).toBe("1 Claude session is working and will be stopped.");

    rmSync(join(env.accountDir, "sessions", `${process.pid}.json`));
    current = [info(prep.launchId, 1)];
    for (const cb of exitListeners) cb(info(prep.launchId, 1), 1);
    await waitFor(() => published(env, "launch.ended").length === 1);
    expect(published(env, "launch.ended")[0]).toEqual({ launchId: prep.launchId, reason: "exit" });
    await call("agents.projects.list");
    expect(published(env, "agents.sessions").at(-1).find((r: any) => r.id === "s1")).toMatchObject({ status: "exited", lifecycle: "exited", exitCode: 1 });
    expect(agentsModule.quitGuard?.()).toBeUndefined();
  });

  test("quit ends open launches with reason quit", async () => {
    const env = makeEnv();
    writeTranscript(env, "s1", "hello world");
    await boot(env);
    await call("agents.projects.add", { path: env.project });
    const prep = await call("agents.prepare", { account: ".claude", sessionId: "s1" });
    (agentsModule.launchers[0] as any).launcher.command(prep.launcher.args, { shell: [] });
    await agentsModule.onQuit?.();
    started = false;
    expect(env.mctx.db.get("SELECT end_reason FROM launch WHERE id = ?", [prep.launchId])).toEqual({ end_reason: "quit" });
  });
});
