import { existsSync, statSync } from "node:fs";
import type { AgentStatus, PidEntry } from "../types";
import type { LaunchStore } from "./launches";
import { isCleanExit } from "./status";

export type RestartPlan = { ok: false; error: "external" | "unknownSession" } | { ok: true; sessionId: string; resume: boolean };

export interface Lifecycle {
  bindByPid(entries: readonly PidEntry[], now: number): { adopted: { launchId: string; from: string; to: string }[] };
  onExit(launchId: string, code: number | null, now: number): { status: AgentStatus; reason: string };
  planRestart(p: { known: boolean; external: boolean; sessionId: string; hasTranscript: boolean }, newId: string): RestartPlan;
  cwdProblem(cwd: string): { error: "cwdMissing"; cwd: string } | null;
}

export const RESUME_BIND_AFTER_MS = 30_000;
export const RESUME_BIND_UNTIL_MS = 120_000;
const FILETIME_EPOCH_MS = 11_644_473_600_000;

/** Process start as epoch ms: a Windows FILETIME string (100 ns since 1601), epoch ms digits, or a date string; null when unreadable. */
export function procStartMs(procStart: string | null): number | null {
  if (procStart === null) return null;
  if (/^\d+$/.test(procStart)) {
    const n = BigInt(procStart);
    return n > 10_000_000_000_000_000n ? Number(n / 10_000n) - FILETIME_EPOCH_MS : Number(n);
  }
  const t = Date.parse(procStart);
  return Number.isNaN(t) ? null : t;
}

const normCwd = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function createLifecycle(deps: { launches: LaunchStore; now(): number }): Lifecycle {
  return {
    bindByPid(entries, now) {
      const adopted: { launchId: string; from: string; to: string }[] = [];
      const live = deps.launches.list().filter((l) => l.endedAt === null);
      const taken = new Set<number>(live.filter((l) => l.pid !== null).map((l) => l.pid as number));
      const runIds = new Set(live.map((l) => l.claudeSessionId).filter((s) => s !== ""));

      for (const l of live) {
        if (l.pid === null) continue;
        const e = entries.find((x) => x.pid === l.pid);
        if (e && e.sessionId !== l.claudeSessionId) {
          deps.launches.replaceSession(l.id, e.sessionId, { keepPid: true });
          adopted.push({ launchId: l.id, from: l.claudeSessionId, to: e.sessionId });
          runIds.add(e.sessionId);
        }
      }

      for (const l of live) {
        if (l.pid !== null) continue;
        let hit = entries.find((e) => e.sessionId === l.claudeSessionId && !taken.has(e.pid));
        if (!hit) {
          const age = now - l.startedAt;
          if (age < RESUME_BIND_AFTER_MS || age > RESUME_BIND_UNTIL_MS) continue;
          const cwd = normCwd(l.cwd);
          let bestStart = Infinity;
          for (const e of entries) {
            if (taken.has(e.pid) || e.cwd === null || normCwd(e.cwd) !== cwd || runIds.has(e.sessionId)) continue;
            const start = procStartMs(e.procStart);
            if (start === null || start <= l.startedAt) continue;
            if (start < bestStart) {
              bestStart = start;
              hit = e;
            }
          }
        }
        if (!hit) continue;
        taken.add(hit.pid);
        if (hit.sessionId !== l.claudeSessionId) {
          if (l.claudeSessionId !== "") adopted.push({ launchId: l.id, from: l.claudeSessionId, to: hit.sessionId });
          runIds.add(hit.sessionId);
        }
        deps.launches.bind(l.id, { claudeSessionId: hit.sessionId, pid: hit.pid });
      }
      return { adopted };
    },
    onExit(launchId, code, now) {
      deps.launches.end(launchId, "exit", now);
      return { status: isCleanExit(code) ? "stopped" : "exited", reason: "exit" };
    },
    planRestart(p, newId) {
      if (!p.known) return { ok: false, error: "unknownSession" };
      if (p.external) return { ok: false, error: "external" };
      return p.hasTranscript ? { ok: true, sessionId: p.sessionId, resume: true } : { ok: true, sessionId: newId, resume: false };
    },
    cwdProblem(cwd) {
      try {
        if (existsSync(cwd) && statSync(cwd).isDirectory()) return null;
      } catch {
        /* treated as missing */
      }
      return { error: "cwdMissing", cwd };
    },
  };
}
