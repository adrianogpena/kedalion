// g8: crash-loop dialog, crash restore, the 60 s tick.
// Spec: lifecycle.md L30-32 (steps 12-14), L62-102 (crash decision, state per scenario), L128-138 (maintenance, worker failure, sleep and resume).
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CRASH_LOOP_QUESTION, type HookContext } from "@kedalion/core";
import { answer, setBaselineMode } from "@kedalion/collectors/baseline";
import { createBackup, decryptVault, WrongPassphrase } from "@kedalion/store/backup";
import { collectorsResume, filesReconcile } from "./ticks";
import type { App, RestoreParts, Ticks } from "./types";

export const CRASH_TITLE = "Kedalion did not close properly";
export const STARTED_CLEAN_TEXT = "Started clean. Unsaved edits are listed in Explorer.";
export const VAULT_TRIES = 3;
export const VAULT_NOT_RESTORED = "Data restored; the vault was not restored.";
const JOURNAL_LIKE = "explorer.journal.%";

export interface RestoreExt extends RestoreParts {
  /** Asks for the vault passphrase when `restore.vault/` exists; once per process, never throws. Call after the window opens (also for a `clean` decision). */
  askVault(): Promise<void>;
}

function setState(app: App, key: string, value: string): void {
  app
    .db()
    .run("insert into app_state (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
}

export function createRestore(app: App): RestoreExt {
  const log = app.log("restore");
  let vaultAsked: Promise<void> | undefined;

  const journalRows = (): number => {
    try {
      return app.db().get<{ n: number }>("select count(*) as n from runtime_state where key like ?", [JOURNAL_LIKE])?.n ?? 0;
    } catch {
      return 0;
    }
  };

  /** lifecycle.md "Start clean": saved browser tabs, step rows and notification baselines go; launches are already ended, the journal stays. */
  function startClean(): void {
    for (const sql of [
      "delete from runtime_state where key = 'browser.tabs'",
      "delete from runtime_state where key like 'collector.baseline.%'",
      "delete from browser_step",
    ]) {
      try {
        app.db().run(sql);
      } catch (e) {
        log.warn(`start clean: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async function runVaultQuestion(): Promise<void> {
    const dir = join(app.home, "restore.vault");
    const file = join(dir, "vault.kdvault");
    if (!existsSync(dir)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      log.warn(`vault part unreadable: ${e instanceof Error ? e.message : String(e)}`);
      rmSync(dir, { recursive: true, force: true });
      app.notifier.notify("app", { body: VAULT_NOT_RESTORED, force: true });
      return;
    }
    let message = "Enter the passphrase of the backup's vault.";
    for (let tries = VAULT_TRIES; tries > 0; tries--) {
      const r = await app.confirm.ask({ title: "Restore the vault", message, input: "passphrase", ok: "Restore" });
      if (r.reason === "noWindow") return;
      if (!r.ok || typeof r.value !== "string") break;
      try {
        const values = decryptVault(parsed, r.value);
        for (const [ref, value] of Object.entries(values)) await app.platform.vault.set(ref, value);
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch (e) {
        if (!(e instanceof WrongPassphrase)) {
          log.warn(`vault part not restored: ${e instanceof Error ? e.message : String(e)}`);
          break;
        }
        message = `Wrong passphrase. ${tries - 1} ${tries - 1 === 1 ? "try" : "tries"} left.`;
      }
    }
    rmSync(dir, { recursive: true, force: true });
    app.notifier.notify("app", { body: VAULT_NOT_RESTORED, force: true });
  }

  const askVault = (): Promise<void> => {
    vaultAsked ??= runVaultQuestion().catch((e) => log.warn(`vault question failed: ${e instanceof Error ? e.message : String(e)}`));
    return vaultAsked;
  };

  async function restore(ctx: HookContext): Promise<void> {
    const failed: string[] = [];
    for (const m of app.registry.modules) {
      if (!m.restore) continue;
      try {
        await m.restore(ctx);
      } catch (e) {
        log.warn(`restore of ${m.id} failed: ${e instanceof Error ? e.message : String(e)}`);
        failed.push(m.id);
      }
    }
    if (failed.length > 0) {
      app.notifier.notify("app", { body: `Kedalion closed unexpectedly. Not restored: ${failed.join(", ")}.`, force: true });
    }
    await askVault();
  }

  return {
    baseline(ctx) {
      setBaselineMode(ctx.decision);
    },
    async askCrashLoop(ctx) {
      const r = await app.confirm.ask({
        title: CRASH_TITLE,
        message: CRASH_LOOP_QUESTION,
        ok: "Restore",
        alt: { label: "Start clean" },
        required: true,
      });
      if (r.reason === "noWindow" || !r.ok) return;
      const clean = r.choice === "alt";
      if (clean) startClean();
      answer(clean ? "clean" : "restore");
      setState(app, "unclean_count", "0");
      if (clean) {
        if (journalRows() > 0) app.notifier.notify("app", { body: STARTED_CLEAN_TEXT, force: true });
        await askVault();
        return;
      }
      await restore(ctx);
    },
    restore,
    askVault,
  };
}

export interface TicksClock {
  now(): number;
  setInterval(fn: () => void, ms: number): () => void;
  /** Delays of the stable-run timer and the post-resume refetch; real timers by default. */
  setTimeout?(fn: () => void, ms: number): () => void;
}

export interface TicksExtras {
  /** The `files` reconcile on resume. */
  reconcile?(): void | Promise<void>;
  /** The collector refetch, 15 s after a resume. */
  refetch?(): void | Promise<void>;
  /** The automatic backup of the daily maintenance. */
  backup?(): void | Promise<void>;
}

export const TICK_MS = 60_000;
export const RESUME_LATE_MS = 120_000;
export const REFETCH_DELAY_MS = 15_000;
export const STABLE_MS = 600_000;
const DAY_MS = 86_400_000;

const realClock: Required<TicksClock> = {
  now: () => Date.now(),
  setInterval(fn, ms) {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  },
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function createTicks(app: App, clock: TicksClock = realClock, extras: TicksExtras = {}): Ticks {
  const log = app.log("ticks");
  const c = { ...realClock, ...clock, setTimeout: clock.setTimeout ?? realClock.setTimeout };
  const reconcile = extras.reconcile ?? filesReconcile;
  const refetch = extras.refetch ?? collectorsResume;
  const backup =
    extras.backup ??
    (() => {
      createBackup(app.db(), { home: app.home, now: () => new Date(c.now()) });
    });
  let cancelTick: (() => void) | undefined;
  let cancelStable: (() => void) | undefined;
  let cancelRefetch: (() => void) | undefined;
  let last = 0;
  let attempted: string | undefined;
  const guard = (what: string, fn: () => void | Promise<void>): void => {
    try {
      const r = fn();
      if (r) r.catch((e) => log.warn(`${what} failed: ${e instanceof Error ? e.message : String(e)}`));
    } catch (e) {
      log.warn(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  async function maintenance(): Promise<void> {
    const now = c.now();
    const day = localDay(now);
    if (attempted === day) return;
    const row = app.db().get<{ value: string }>("select value from app_state where key = 'maintenance.day'");
    if (row?.value === day) {
      attempted = day;
      return;
    }
    attempted = day;
    // trash purge and the 90-day launch purge run in the agents runtime already
    app.db().run("delete from tool_call where at < ?", [now - 90 * DAY_MS]);
    app.db().run("delete from collector_cache where fetched_at is not null and fetched_at < ?", [now - 30 * DAY_MS]);
    await backup();
    setState(app, "maintenance.day", day);
  }

  const runMaintenance = () => guard("daily maintenance", maintenance);

  function tick(): void {
    const now = c.now();
    const late = now - last > TICK_MS + RESUME_LATE_MS;
    last = now;
    runMaintenance();
    if (!late) return;
    guard("reconcile", reconcile);
    cancelRefetch?.();
    cancelRefetch = c.setTimeout(() => {
      cancelRefetch = undefined;
      guard("collector refetch", refetch);
    }, REFETCH_DELAY_MS);
  }

  return {
    start() {
      if (cancelTick) return;
      last = c.now();
      runMaintenance();
      cancelTick = c.setInterval(tick, TICK_MS);
      cancelStable = c.setTimeout(() => {
        cancelStable = undefined;
        guard("unclean_count reset", () => setState(app, "unclean_count", "0"));
      }, STABLE_MS);
    },
    stop() {
      cancelTick?.();
      cancelStable?.();
      cancelRefetch?.();
      cancelTick = cancelStable = cancelRefetch = undefined;
    },
  };
}
