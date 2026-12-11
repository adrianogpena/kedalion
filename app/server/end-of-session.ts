// g7: OS logoff/shutdown in two phases. Spec: lifecycle.md L56.
import type { QuitDeps } from "./types";

export const END_BUDGET_MS = 4000;
export const FLUSH_ASK_MS = 2000;

export interface QuitExtras {
  /** Returns the cancel function. */
  setTimer?(fn: () => void, ms: number): () => void;
  /** Quit guard items beyond the registry modules (tests). */
  guards?(): Array<() => string | undefined | Promise<string | undefined>>;
}

export function timerOf(extras: QuitExtras): NonNullable<QuitExtras["setTimer"]> {
  return (
    extras.setTimer ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    })
  );
}

/** Resolves when `work` settles or after `ms`, whichever is first; never rejects. */
export function within(work: Promise<unknown>, ms: number, setTimer: NonNullable<QuitExtras["setTimer"]>): Promise<void> {
  return new Promise<void>((resolve) => {
    const cancel = setTimer(resolve, ms);
    const done = () => {
      cancel();
      resolve();
    };
    work.then(done, done);
  });
}

export function setState(db: { run(sql: string, params?: unknown[]): unknown }, key: string, value: string): void {
  db.run("insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
}

/** Registers the OS logoff handler on the shell host. */
export function registerEndOfSession(deps: QuitDeps, extras: QuitExtras = {}): void {
  const { app } = deps;
  const log = app.log("quit");
  const setTimer = timerOf(extras);
  const attempt = async (what: string, fn: () => unknown) => {
    try {
      await fn();
    } catch (e) {
      log.error(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  let startedAt: number | undefined;
  const now = () => app.opts.now?.() ?? Date.now();

  deps.shell.onEndOfSession({
    async query() {
      startedAt = now();
      await attempt("write shutdown.reason", () => setState(app.db(), "shutdown.reason", "os"));
      const work = Promise.all([
        attempt("journal flush", () => app.host.askPages?.("ui.flush", {}, FLUSH_ASK_MS)),
        attempt("worker flush", () => deps.flushWorker?.()),
      ]);
      await within(work, END_BUDGET_MS, setTimer);
    },
    async end(confirmed) {
      if (!confirmed) {
        await attempt("clear shutdown.reason", () => setState(app.db(), "shutdown.reason", ""));
        return;
      }
      const left = startedAt === undefined ? END_BUDGET_MS : Math.max(500, END_BUDGET_MS - (now() - startedAt));
      await within(attempt("onQuit", () => app.quitModules()), left, setTimer);
      app.exit(0);
    },
  });
}
