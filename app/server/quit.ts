// g7: quit guard, shutdown sequence, OS logoff.
// Spec: lifecycle.md L38-56 (shutdown, OS logoff), L104-117 (writers), process.md (shutdown order); app.md L165, L210-212 (app.quit, confirm).
import { collectQuitGuards, quitBlockers } from "@kedalion/core";
import { registerEndOfSession, setState, timerOf, within, type QuitExtras } from "./end-of-session";
import type { Quit, QuitDeps } from "./types";

export const DIRTY_ASK_MS = 2000;
export const SAVE_ASK_MS = 600_000;
export const WORKER_FLUSH_MS = 5000;
const JOURNAL_LIKE = "explorer.journal.%";

export const NOT_RESPONDING = "A window is not responding and may hold unsaved edits.";

interface Dirty {
  unsaved: number;
  untitled: number;
}

const isDirty = (v: unknown): v is Dirty =>
  typeof v === "object" && v !== null && typeof (v as Dirty).unsaved === "number";

export function createQuit(deps: QuitDeps, extras: QuitExtras = {}): Quit {
  const { app } = deps;
  const log = app.log("quit");
  const setTimer = timerOf(extras);
  let dialogOpen = false;
  let running = false;

  const fail = (what: string, e: unknown) => log.error(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  const step = async (what: string, fn: () => unknown) => {
    const t0 = Date.now();
    try {
      await fn();
    } catch (e) {
      fail(what, e);
    }
    const ms = Date.now() - t0;
    if (ms >= 200) log.info(`${what} took ${ms} ms`);
  };

  async function askDirty(): Promise<{ unsaved: number; silent: boolean }> {
    const pages = app.host.pages?.() ?? [];
    if (pages.length === 0 || !app.host.askPages) return { unsaved: 0, silent: false };
    let answers: Map<string, unknown>;
    try {
      answers = await app.host.askPages("ui.dirty", {}, DIRTY_ASK_MS);
    } catch (e) {
      fail("ui.dirty", e);
      answers = new Map();
    }
    let unsaved = 0;
    let silent = false;
    for (const p of pages) {
      const a = answers.get(p.page);
      if (isDirty(a)) unsaved += a.unsaved;
      else silent = true;
    }
    return { unsaved, silent };
  }

  async function saveAll(): Promise<boolean> {
    if (!app.host.askPages) return true;
    const pages = app.host.pages?.() ?? [];
    const answers = await app.host.askPages("ui.save", {}, SAVE_ASK_MS);
    for (const p of pages) {
      const a = answers.get(p.page) as { ok?: unknown } | undefined;
      if (!a || a.ok !== true) return false;
    }
    return true;
  }

  async function confirmed(reason: "user" | "signal"): Promise<boolean> {
    if (reason === "signal") return true;
    const { unsaved, silent } = await askDirty();
    const explorer = (app.config.get() as Record<string, unknown>).explorer as Record<string, unknown> | undefined;
    const listFiles = explorer?.confirmCloseDirty !== false;
    const lines: string[] = [];
    if (unsaved > 0 && listFiles) lines.push(`${unsaved} unsaved ${unsaved === 1 ? "file" : "files"}`);
    const guards = extras.guards ? extras.guards() : collectQuitGuards(app.registry.modules, undefined);
    for (const m of await quitBlockers(guards)) lines.push(m);
    if (silent) lines.push(NOT_RESPONDING);

    if (unsaved > 0 && !listFiles) {
      if (!(await saveAll())) return false;
      if (lines.length === 0) return true;
    } else if (lines.length === 0) return true;

    const saving = unsaved > 0 && listFiles;
    dialogOpen = true;
    let r;
    try {
      r = await app.confirm.ask(
        saving
          ? { title: "Quit Kedalion?", message: lines.join("\n"), ok: "Save all and quit", alt: { label: "Quit without saving", danger: true } }
          : { title: "Quit Kedalion?", message: lines.join("\n"), ok: "Quit", danger: true },
        { quit: true },
      );
    } finally {
      dialogOpen = false;
    }
    if (!r.ok) return false;
    if (saving && r.choice !== "alt") return saveAll();
    return true;
  }

  async function shutdown(): Promise<void> {
    deps.windows.hideAll?.();
    await step("onQuit", () => app.quitModules());
    await step("windows", () => deps.windows.closeAll());
    if (deps.flushWorker) await within(step("worker flush", () => deps.flushWorker?.()), WORKER_FLUSH_MS, setTimer);
    await step("runtime_state", () => app.db().run("delete from runtime_state where key not like ?", [JOURNAL_LIKE]));
    await step("flags", () => {
      const db = app.db();
      db.transaction(() => {
        setState(db, "shutdown.clean", "true");
        setState(db, "shutdown.reason", "user");
        setState(db, "unclean_count", "0");
      });
    });
    await step("relaunch", () => app.host.relaunch?.());
    app.exit(0);
  }

  const quit: Quit = {
    async quit(reason) {
      if (dialogOpen || running) {
        deps.windows.focusMain();
        return false;
      }
      running = true;
      let go = false;
      try {
        go = await confirmed(reason);
      } catch (e) {
        fail("quit guard", e);
      }
      if (!go) {
        running = false;
        return false;
      }
      await shutdown();
      return true;
    },
  };

  app.host.quit = (reason) => quit.quit(reason);
  registerEndOfSession(deps, extras);
  return quit;
}
