import { describe, expect, test } from "bun:test";
import { approvalKey } from "@kedalion/core/approvals";
import { createHooks, hookKeyOf, type HookSpawn } from "../../src/ext/g9";
import type { AgentStatus, HookEvent } from "../../src/types";

const ev = (status: AgentStatus, over: Partial<HookEvent> = {}): HookEvent => ({
  claudeSessionId: "s1",
  launchId: "l1",
  status,
  label: "My session",
  project: "proj",
  cwd: "/work",
  ...over,
});

function setup(opts: { approved?: boolean; timeoutMs?: number; hooks?: Partial<Record<string, string>> } = {}) {
  const toasts: { title: string; body: string }[] = [];
  const spawned: { cmd: string; args: string[]; cwd?: string; env: Record<string, string> }[] = [];
  const exits: Array<(code: number | null) => void> = [];
  const killed: number[] = [];
  const spawn: HookSpawn = (cmd, args, o) => {
    spawned.push({ cmd, args, cwd: o.cwd, env: o.env });
    const idx = exits.length;
    return {
      error: undefined,
      onExit(cb) {
        exits.push(cb);
        return () => {};
      },
      async kill() {
        killed.push(idx);
      },
    };
  };
  const hooks = createHooks({
    hooks: () => ({ onRunning: "run-it", onWaiting: "wait-it", onDone: "done-it", onError: "", ...opts.hooks }),
    isApproved: (k) => opts.approved !== false && k.length > 0,
    notify: (t) => toasts.push(t),
    env: () => ({ PATH: "p", KEDALION_SESSION_ID: "mcp", KEDALION_MCP_TOKEN: "t" }),
    timeoutMs: opts.timeoutMs,
    spawn,
    exists: (p) => p === "/work",
    platform: "linux",
  });
  return { hooks, toasts, spawned, exits, killed };
}

describe("hookKeyOf", () => {
  test("category map", () => {
    expect(hookKeyOf("running")).toBe("onRunning");
    expect(hookKeyOf("starting")).toBe("onRunning");
    expect(hookKeyOf("needs-you")).toBe("onWaiting");
    expect(hookKeyOf("done")).toBe("onDone");
    expect(hookKeyOf("error")).toBe("onError");
    expect(hookKeyOf("exited")).toBe("onError");
    expect(hookKeyOf("idle")).toBeUndefined();
    expect(hookKeyOf("stopped")).toBeUndefined();
  });
});

describe("createHooks", () => {
  test("runs the approved command through sh -c with the hook env", () => {
    const { hooks, spawned } = setup();
    hooks.runHook(ev("needs-you"));
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.cmd).toBe("sh");
    expect(spawned[0]?.args).toEqual(["-c", "wait-it"]);
    expect(spawned[0]?.cwd).toBe("/work");
    expect(spawned[0]?.env).toEqual({
      PATH: "p",
      KEDALION_CLAUDE_SESSION_ID: "s1",
      KEDALION_LAUNCH_ID: "l1",
      KEDALION_STATUS: "needs-you",
      KEDALION_LABEL: "My session",
      KEDALION_PROJECT: "proj",
      KEDALION_CWD: "/work",
    });
  });

  test("starting reports running; missing cwd is dropped; empty command does nothing", () => {
    const { hooks, spawned } = setup();
    hooks.runHook(ev("starting", { cwd: "/nope" }));
    expect(spawned[0]?.env.KEDALION_STATUS).toBe("running");
    expect(spawned[0]?.cwd).toBeUndefined();
    hooks.runHook(ev("error"));
    hooks.runHook(ev("idle"));
    expect(spawned).toHaveLength(1);
  });

  test("an unapproved command toasts once per command", () => {
    const { hooks, toasts, spawned } = setup({ approved: false });
    hooks.runHook(ev("done"));
    hooks.runHook(ev("done"));
    hooks.runHook(ev("running"));
    expect(spawned).toEqual([]);
    expect(toasts).toEqual([
      { title: "Hook not approved", body: "Allow it in Settings > Agents" },
      { title: "Hook not approved", body: "Allow it in Settings > Agents" },
    ]);
  });

  test("approval key is the trimmed command", () => {
    const seen: string[] = [];
    const h = createHooks({
      hooks: () => ({ onRunning: "  go  ", onWaiting: "", onDone: "", onError: "" }),
      isApproved: (k) => {
        seen.push(k);
        return false;
      },
      notify: () => {},
    });
    h.runHook(ev("running"));
    expect(seen).toEqual([approvalKey.hook("go")]);
  });

  test("a hook running past the timeout is killed with a toast", async () => {
    const { hooks, toasts, killed } = setup({ timeoutMs: 10 });
    hooks.runHook(ev("done"));
    await Bun.sleep(40);
    expect(killed).toEqual([0]);
    expect(toasts).toEqual([{ title: "Hook timed out", body: "done-it" }]);
  });

  test("a hook that exits in time is not killed", async () => {
    const { hooks, toasts, killed, exits } = setup({ timeoutMs: 20 });
    hooks.runHook(ev("done"));
    exits[0]?.(0);
    await Bun.sleep(50);
    expect(killed).toEqual([]);
    expect(toasts).toEqual([]);
  });

  test("a spawn that throws toasts Hook failed to start", () => {
    const toasts: { title: string; body: string }[] = [];
    const h = createHooks({
      hooks: () => ({ onRunning: "x", onWaiting: "", onDone: "", onError: "" }),
      isApproved: () => true,
      notify: (t) => toasts.push(t),
      spawn: () => {
        throw new Error("boom");
      },
    });
    h.runHook(ev("running"));
    expect(toasts).toEqual([{ title: "Hook failed to start", body: "boom" }]);
  });

  test("a child that failed to start toasts with its error", () => {
    const toasts: { title: string; body: string }[] = [];
    const h = createHooks({
      hooks: () => ({ onRunning: "x", onWaiting: "", onDone: "", onError: "" }),
      isApproved: () => true,
      notify: (t) => toasts.push(t),
      spawn: () => ({
        error: new Error("ENOENT"),
        onExit(cb) {
          cb(null);
          return () => {};
        },
        async kill() {},
      }),
    });
    h.runHook(ev("running"));
    expect(toasts).toEqual([{ title: "Hook failed to start", body: "ENOENT" }]);
  });
});
