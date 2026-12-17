import { homedir } from "node:os";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import type { Db } from "@kedalion/core";
import { openDb } from "@kedalion/platform/sqlite";
import { createBackup } from "@kedalion/store/backup";
import type { MainToWorker, UsageSnapshot, WorkerToMain } from "../types";
import { runChecks } from "./checks";
import { scanCopilot } from "./copilot";
import { runScan } from "./scan";
import { ingestSpool, recordLimitSample, spoolDir } from "./spool";
import { scanTimesheet, type SlotMemory } from "./timesheet";
import { createFoldedRunner, createIndexWatch, type IndexWatch, type IndexWatchDeps } from "./watch";

export interface WorkerCoreDeps {
  post(msg: WorkerToMain): void;
  now?: () => number;
  open?: (file: string) => Db;
  userHome?: string;
  watch?: IndexWatchDeps["watch"];
  setTimer?: IndexWatchDeps["setTimer"];
}

interface Req {
  quick: boolean;
  complete: boolean;
}

/** The message loop of the `agents-index` Worker; `worker.ts` wires it to `self`, tests drive it directly. */
export function createWorkerCore(deps: WorkerCoreDeps): { handle(msg: MainToWorker): Promise<void> | void } {
  const now = deps.now ?? Date.now;
  const open = deps.open ?? openDb;
  const post = deps.post;
  let db: Db | null = null;
  let home = "";
  let accounts: { id: string; dir: string }[] = [];
  let snapshot: UsageSnapshot | null = null;
  let watcher: IndexWatch | null = null;
  const slotMemory: SlotMemory = new Map();

  const checks = () => {
    if (!db || !snapshot) return false;
    const toasts = runChecks(db, snapshot, now());
    for (const toast of toasts) post({ type: "toast", toast });
    return toasts.length > 0;
  };

  const spool = (): boolean => {
    if (!db) return false;
    const r = ingestSpool(db, home, now());
    for (const m of r.launchMaps) post({ type: "launchMap", ...m });
    if (r.latest.length) post({ type: "statusline", latest: r.latest });
    if (r.latest.length) checks();
    return r.latest.length > 0;
  };

  /** A statusline refresh changes only usage: no session or timesheet scan. */
  const refreshSpool = () => {
    try {
      if (spool()) post({ type: "changed", topic: "usage" });
    } catch (e) {
      post({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  const refresh = async (req: Req) => {
    const d = db;
    if (!d) return;
    try {
      let usage = spool();
      let sessions = false;
      const projects = d.all<{ path: string }>("SELECT path FROM agents_project");
      const res = await runScan(d, { accounts, projects, quick: req.quick, now });
      if (res.changedFiles > 0 || res.vanished > 0) sessions = true;
      let timesheet = false;
      if (!req.quick) {
        if (res.changedFiles > 0) usage = true;
        const claude = await scanTimesheet(d, accounts, slotMemory);
        const copilot = await scanCopilot(d, deps.userHome ?? homedir(), now(), slotMemory);
        timesheet = claude + copilot > 0;
        if (usage) checks();
      }
      if (sessions) post({ type: "changed", topic: "sessions" });
      if (usage) post({ type: "changed", topic: "usage" });
      if (timesheet) post({ type: "changed", topic: "timesheet" });
      if (req.complete) post({ type: "scanComplete" });
    } catch (e) {
      post({ type: "error", message: e instanceof Error ? e.message : String(e) });
      if (req.complete) post({ type: "scanComplete" });
    }
  };

  const runner = createFoldedRunner<Req>(refresh, (a, b) => ({ quick: a.quick && b.quick, complete: a.complete || b.complete }));

  const dirs = () => accounts.flatMap((a) => [join(a.dir, "projects"), join(a.dir, "sessions")]);

  return {
    handle(msg) {
      switch (msg.type) {
        case "init": {
          watcher?.stop();
          db?.close();
          db = open(msg.dbFile);
          home = msg.home;
          accounts = msg.accounts;
          watcher = createIndexWatch({
            dirs,
            watch: deps.watch,
            setTimer: deps.setTimer,
            spoolDirs: () => [spoolDir(home)],
            onTrigger: (kind) => (kind === "spool" ? refreshSpool() : runner.request({ quick: false, complete: false })),
          });
          spool();
          post({ type: "ready" });
          return;
        }
        case "snapshot":
          snapshot = msg.snapshot;
          if (checks()) post({ type: "changed", topic: "usage" });
          return;
        case "limitSample": {
          const d = db;
          if (!d) return;
          let inserted = 0;
          d.transaction(() => {
            inserted = recordLimitSample(d, msg.account, msg.ts, msg.samples, msg.email);
          });
          if (inserted > 0) {
            checks();
            post({ type: "changed", topic: "usage" });
          }
          return;
        }
        case "scan":
          runner.request({ quick: msg.quick, complete: true });
          return;
        case "reconcile":
          runner.request({ quick: false, complete: false });
          return;
        case "flush":
          return runner.idle().then(() => post({ type: "flushed" }));
        case "backup":
          if (db) {
            try {
              const r = createBackup(db, { home, now: () => new Date(now()) });
              post({ type: "backupDone", id: r.id });
            } catch (e) {
              post({ type: "error", message: e instanceof Error ? e.message : String(e) });
            }
          }
          return;
        case "stop":
          watcher?.stop();
          watcher = null;
          db?.close();
          db = null;
          return;
      }
    },
  };
}

if (!isMainThread) {
  const scope = self as unknown as { postMessage(m: WorkerToMain): void; onmessage: ((ev: { data: MainToWorker }) => void) | null; close(): void };
  const core = createWorkerCore({ post: (m) => scope.postMessage(m) });
  scope.onmessage = (ev) => {
    const r = core.handle(ev.data);
    if (ev.data.type === "stop") scope.close();
    else if (r) r.catch((e) => scope.postMessage({ type: "error", message: String(e) }));
  };
}
