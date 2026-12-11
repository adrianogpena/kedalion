import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentsModule } from "../../src/module";
import { agentsRuntimeOptions } from "../../src/ext/g16";
import { agentsInitial } from "../../src/runtime/snapshot-host";
import { fakeIndexer, makeEnv, waitFor, writeTranscript, type Env } from "../integration/helpers";

const claudeCommand = {
  argv: async () => ["claude"],
  extraArgs: () => [],
  available: async () => true,
  invalidate() {},
  peek: () => ({ argv: ["claude"], available: true }),
};

let started = false;
let env: Env | undefined;
afterEach(async () => {
  if (started) await agentsModule.onQuit?.();
  started = false;
  if (env) {
    const root = dirname(env.userHome);
    if (root.startsWith(tmpdir()) && root !== tmpdir()) rmSync(root, { recursive: true, force: true });
  }
  env = undefined;
});

async function boot(extra: Record<string, unknown> = {}) {
  env = makeEnv();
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
  await agentsModule.start!(env.mctx);
  started = true;
  return { env, fake };
}

test("the runtime starts the live poll when the Worker is ready: _live.json and a limitSample", async () => {
  let calls = 0;
  const fetchFake = (async () => (calls++, new Response(JSON.stringify({ limits: [{ kind: "session", percent: 33 }] })))) as unknown as typeof fetch;
  env = makeEnv();
  writeFileSync(join(env.accountDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", expiresAt: Date.now() + 1e9 } }));
  const fake = fakeIndexer(env.mctx);
  for (const k of Object.keys(agentsRuntimeOptions)) delete (agentsRuntimeOptions as Record<string, unknown>)[k];
  Object.assign(agentsRuntimeOptions, {
    userHome: env.userHome,
    indexer: fake.indexer,
    isApproved: () => false,
    claudeCommand,
    git: { status: async () => ({ files: [] }) },
    fetch: fetchFake,
  });
  await agentsModule.start!(env.mctx);
  started = true;
  await waitFor(() => fake.posted.some((m) => m.type === "limitSample"));
  const sample = fake.posted.find((m) => m.type === "limitSample");
  expect(sample).toMatchObject({ type: "limitSample", account: ".claude", samples: [{ window: "5h", percent: 33, resetsAt: null }] });
  expect(existsSync(join(env.kedalionHome, "agents", "usage", ".claude", "_live.json"))).toBe(true);
  expect(calls).toBe(1);
});

test("the snapshot getters return the last published payloads", async () => {
  const { env: e } = await boot();
  writeTranscript(e, "s1", "hello world");
  await waitFor(() => Array.isArray(agentsInitial("sessions")));
  expect(agentsInitial("sessions")).toEqual([]);
  expect(agentsInitial("status")).toEqual({});
  expect(agentsInitial("accountPrefs")).toBeDefined();
  await agentsModule.onQuit?.();
  started = false;
  expect(agentsInitial("sessions")).toBeUndefined();
});
