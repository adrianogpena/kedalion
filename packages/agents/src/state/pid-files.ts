import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentStatus, PidEntry } from "../types";

export interface PidDeps {
  processAlive(pid: number): boolean;
  processStartTime(pid: number): string | undefined;
}

/**
 * Scans `<account.dir>/sessions/<pid>.json` (`<pid>.<hash>.key` files and unparsable files are ignored).
 * Live = pid alive and, when `procStart` is present, the process start equals it (an unreadable start counts as a match).
 */
export function scanPidFiles(account: { id: string; dir: string }, deps: PidDeps): { live: PidEntry[]; stale: PidEntry[] } {
  const dir = join(account.dir, "sessions");
  const out: { live: PidEntry[]; stale: PidEntry[] } = { live: [], stale: [] };
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, n), "utf8")) as Record<string, unknown>;
      const pid = Number(j.pid ?? n.slice(0, -5));
      if (!Number.isInteger(pid) || typeof j.sessionId !== "string") continue;
      const procStart = typeof j.procStart === "string" ? j.procStart : null;
      const entry: PidEntry = {
        pid,
        sessionId: j.sessionId,
        cwd: typeof j.cwd === "string" ? j.cwd : null,
        procStart,
        rawStatus: typeof j.status === "string" ? j.status : null,
        account: account.id,
        file: join(dir, n),
        keyFiles: names.filter((f) => f.startsWith(`${pid}.`) && f.endsWith(".key")).map((f) => join(dir, f)),
      };
      let ours = deps.processAlive(pid);
      if (ours && procStart !== null) {
        const start = deps.processStartTime(pid);
        ours = start === undefined || start === procStart;
      }
      (ours ? out.live : out.stale).push(entry);
    } catch {
      /* unreadable file: skipped */
    }
  }
  return out;
}

/** Raw pid-file status: `busy` running, `waiting` needs-you, anything else idle (`shell` sets `shellOnly`). */
export function mapRawStatus(raw: string | null): { status: AgentStatus; shellOnly: boolean } {
  if (raw === "busy") return { status: "running", shellOnly: false };
  if (raw === "waiting") return { status: "needs-you", shellOnly: false };
  return { status: "idle", shellOnly: raw === "shell" };
}
