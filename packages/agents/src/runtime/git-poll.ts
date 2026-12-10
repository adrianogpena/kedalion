import { realTimers, type Timers } from "./timers";

export const GIT_POLL_MS = 5000;

export interface GitBadge {
  branch: string | null;
  ahead: number;
  behind: number;
  dirty: number;
}

export interface GitPollDeps {
  status(opts: { cwd: string; light: true }): Promise<{ branch: string; ahead: number; behind: number; dirty: number }>;
  /** Pushes `{[cwd]: badge | null}` on `agents.git`. */
  publish(payload: Record<string, GitBadge | null>): void;
  /** `agents.gitStatus`. */
  enabled(): boolean;
  timers?: Timers;
}

/**
 * agents.md § Git status poll: only the folder of the shown session, at once and then 5 s after the previous call ended,
 * only while a session is shown and the setting is on. Never cached; a failing call (no git) publishes null.
 */
export function createGitPoll(deps: GitPollDeps): { setShown(cwd: string | null): void; recheck(): void; stop(): void } {
  const timers = deps.timers ?? realTimers;
  let cwd: string | null = null;
  let generation = 0;
  let timer: unknown;
  let running = false;

  const clear = () => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };

  const loop = async (gen: number, folder: string) => {
    if (gen !== generation) return;
    let badge: GitBadge | null = null;
    try {
      const s = await deps.status({ cwd: folder, light: true });
      badge = { branch: s.branch ? s.branch : null, ahead: s.ahead, behind: s.behind, dirty: s.dirty };
    } catch {
      badge = null;
    }
    if (gen !== generation) return;
    deps.publish({ [folder]: badge });
    timer = timers.setTimeout(() => void loop(gen, folder), GIT_POLL_MS);
  };

  const start = () => {
    clear();
    generation++;
    running = cwd !== null && deps.enabled();
    if (running) void loop(generation, cwd as string);
  };

  return {
    setShown(next) {
      if (next === cwd && running === deps.enabled() && (running || next === null)) return;
      cwd = next;
      start();
    },
    recheck: start,
    stop() {
      cwd = null;
      running = false;
      generation++;
      clear();
    },
  };
}
