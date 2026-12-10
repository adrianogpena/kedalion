import { existsSync } from "node:fs";
import { approvalKey } from "@kedalion/core/approvals";
import { spawn as procSpawn } from "@kedalion/proc";
import type { AgentStatus, HookEvent, HookKey } from "../types";

export const HOOK_TIMEOUT_MS = 60_000;

/** Hook for a status: running and starting => onRunning, needs-you => onWaiting, done => onDone, error and exited => onError; idle and stopped none. */
export function hookKeyOf(status: AgentStatus): HookKey | undefined {
  switch (status) {
    case "running":
    case "starting":
      return "onRunning";
    case "needs-you":
      return "onWaiting";
    case "done":
      return "onDone";
    case "error":
    case "exited":
      return "onError";
    default:
      return undefined;
  }
}

const statusValue = (status: AgentStatus): string => {
  if (status === "starting") return "running";
  if (status === "exited") return "error";
  return status;
};

export interface HookChild {
  readonly error?: Error | undefined;
  onExit(cb: (code: number | null) => void): () => void;
  kill(): Promise<void>;
}

export type HookSpawn = (cmd: string, args: string[], opts: { cwd?: string; env: Record<string, string> }) => HookChild;

const defaultSpawn: HookSpawn = (cmd, args, opts) => procSpawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "ignore", "ignore"] });

export interface Hooks {
  runHook(ev: HookEvent): void;
}

export function createHooks(deps: {
  hooks(): Record<HookKey, string>;
  isApproved(key: string): boolean;
  notify(toast: { title: string; body: string }): void;
  env?(): NodeJS.ProcessEnv;
  timeoutMs?: number;
  spawn?: HookSpawn;
  exists?(path: string): boolean;
  platform?: NodeJS.Platform;
}): Hooks {
  const spawn = deps.spawn ?? defaultSpawn;
  const exists = deps.exists ?? ((p: string) => existsSync(p));
  const timeoutMs = deps.timeoutMs ?? HOOK_TIMEOUT_MS;
  const win = (deps.platform ?? process.platform) === "win32";
  const warned = new Set<string>();

  const buildEnv = (ev: HookEvent): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(deps.env?.() ?? process.env)) {
      if (v !== undefined && !k.toUpperCase().startsWith("KEDALION_")) env[k] = v;
    }
    env.KEDALION_CLAUDE_SESSION_ID = ev.claudeSessionId;
    env.KEDALION_LAUNCH_ID = ev.launchId;
    env.KEDALION_STATUS = statusValue(ev.status);
    env.KEDALION_LABEL = ev.label;
    env.KEDALION_PROJECT = ev.project;
    env.KEDALION_CWD = ev.cwd;
    return env;
  };

  const safeNotify = (title: string, body: string) => {
    try {
      deps.notify({ title, body });
    } catch {
      // a toast problem must not stop the hook flow
    }
  };

  return {
    runHook(ev) {
      try {
        const key = hookKeyOf(ev.status);
        if (!key) return;
        const raw = deps.hooks()[key];
        const command = typeof raw === "string" ? raw.trim() : "";
        if (!command) return;
        if (!deps.isApproved(approvalKey.hook(command))) {
          if (!warned.has(command)) {
            warned.add(command);
            safeNotify("Hook not approved", "Allow it in Settings > Agents");
          }
          return;
        }
        const child = spawn(win ? "cmd" : "sh", win ? ["/C", command] : ["-c", command], {
          cwd: ev.cwd && exists(ev.cwd) ? ev.cwd : undefined,
          env: buildEnv(ev),
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        let ended = false;
        child.onExit((code) => {
          ended = true;
          if (timer) clearTimeout(timer);
          if (code === null && child.error) safeNotify("Hook failed to start", child.error.message);
        });
        if (ended) return;
        timer = setTimeout(() => {
          if (ended) return;
          safeNotify("Hook timed out", command);
          void child.kill().catch(() => {});
        }, timeoutMs);
        timer.unref?.();
      } catch (e) {
        safeNotify("Hook failed to start", e instanceof Error ? e.message : String(e));
      }
    },
  };
}
