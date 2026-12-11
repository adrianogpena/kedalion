import { expect, test } from "bun:test";
import { boot, MSG, type BootDeps, type StepName } from "../src/boot";
import { DbNewer, DbUnreadable, type Db } from "../src/ports";

function setup(over: { rows?: Record<string, string>; open?: () => Db; pending?: boolean; held?: boolean } = {}) {
  const events: string[] = [];
  const rows: Record<string, string> = over.rows ?? {};
  const db: Db = {
    exec() {},
    run(_s, p) {
      events.push(`write:${p![0]}`);
      rows[p![0] as string] = p![1] as string;
      return { changes: 1, lastInsertRowid: 0 };
    },
    get<T>(_s: string, p?: unknown[]) {
      const v = rows[p![0] as string];
      return (v === undefined ? undefined : { value: v }) as T | undefined;
    },
    all: () => [],
    transaction: (fn) => fn(),
    close: () => void events.push("db.close"),
  };
  const shown: string[] = [];
  const printed: string[] = [];
  const deps: BootDeps = {
    home: "/home",
    backupsDir: "/home/backups",
    flags: {},
    platform: { showError: (_t, m) => void shown.push(m) },
    store: {
      open: over.open ?? (() => db),
      userVersion: () => 0,
      migrate: (_d, _m, o) => {
        if (over.pending) o.beforePending(0);
        events.push("migrate");
      },
      backupBeforeMigration: () => void events.push("backup"),
      swapRestorePending: () => ({ swapped: false }),
    },
    migrations: [],
    lock: {
      acquire: async () => {
        events.push("lock");
        return over.held ?? true;
      },
      handOff: async () => void events.push("handoff"),
      release: () => void events.push("lock.release"),
    },
    listen: async () => ({ port: 1, close: () => void events.push("listener.close") }),
    openWindow: () => void events.push("window"),
    print: (m) => void printed.push(m),
  };
  return { deps, events, rows, shown, printed };
}

const ORDER_CLEAN: StepName[] = [
  "lock", "listen", "swap", "db", "migrate", "crash", "importer", "approvals", "worker", "mcp",
  "statusline", "files", "collectors", "agents", "window",
];

test("startup order, clean", async () => {
  const { deps } = setup();
  const r = await boot(deps);
  expect(r.status).toBe("started");
  expect(r.steps).toEqual(ORDER_CLEAN);
});

test("ready flag only after window; ask adds dialog, restore adds restore", async () => {
  const { deps } = setup({ rows: { "shutdown.clean": "false", unclean_count: "1" } });
  const seen: boolean[] = [];
  deps.openWindow = () => void seen.push(deps.state!.ready);
  deps.state = { ready: false };
  const r = await boot(deps);
  expect(seen).toEqual([false]);
  expect(deps.state.ready).toBe(true);
  expect(r.steps.slice(-2)).toEqual(["window", "crashDialog"]);

  const s2 = setup({ rows: { "shutdown.clean": "false" } });
  const r2 = await boot(s2.deps);
  expect(r2.steps.slice(-2)).toEqual(["window", "restore"]);
  expect(r2.status === "started" && r2.decision).toBe("restore");
});

test("hooks run in order after approvals", async () => {
  const { deps } = setup();
  const ran: string[] = [];
  deps.hooks = { worker: () => void ran.push("worker"), mcp: () => void ran.push("mcp"), importer: () => void ran.push("importer") };
  await boot(deps);
  expect(ran).toEqual(["importer", "worker", "mcp"]);
});

test("a module starts after the importer hook", async () => {
  const { deps } = setup();
  const ran: string[] = [];
  deps.hooks = {
    importer: () => void ran.push("importer"),
    approvals: () => void ran.push("approvals"),
    worker: () => void ran.push("worker"),
  };
  deps.modules = [{ id: "m", start: () => void ran.push("module") } as never];
  deps.moduleContext = () => ({}) as never;
  const r = await boot(deps);
  expect(ran).toEqual(["importer", "approvals", "module", "worker"]);
  expect(r.steps.slice(5, 9)).toEqual(["crash", "importer", "approvals", "modules"]);
});

test("swap notice is raised as one toast after the swap step", async () => {
  const { deps, events } = setup();
  deps.store.swapRestorePending = () => ({ swapped: false, notice: "The backup to restore could not be read; nothing was changed." });
  const toasts: string[] = [];
  deps.notify = (t) => void toasts.push(t.body);
  const r = await boot(deps);
  expect(r.status).toBe("started");
  expect(toasts).toEqual(["The backup to restore could not be read; nothing was changed."]);
  expect(events.indexOf("window")).toBeGreaterThan(-1);
});

test("no swap notice, no toast", async () => {
  const { deps } = setup();
  const toasts: string[] = [];
  deps.notify = (t) => void toasts.push(t.body);
  await boot(deps);
  expect(toasts).toEqual([]);
});

test("backup before a pending migration", async () => {
  const { deps, events } = setup({ pending: true });
  await boot(deps);
  expect(events.filter((e) => e === "backup" || e === "migrate")).toEqual(["backup", "migrate"]);
});

test("crash check writes flags after decide", async () => {
  const { deps, rows } = setup({ rows: { "shutdown.clean": "false", unclean_count: "1" } });
  const r = await boot(deps);
  expect(r.status === "started" && r.decision).toBe("ask");
  expect(rows["unclean_count"]).toBe("2");
  expect(rows["shutdown.clean"]).toBe("false");
});

test("unreadable db stops the start and cleans up", async () => {
  const { deps, events, shown } = setup({
    open: () => {
      throw new DbUnreadable("file is not a database");
    },
  });
  const r = await boot(deps);
  expect(r.status).toBe("failed");
  expect(r.steps.at(-1)).toBe("db");
  expect(shown).toEqual([MSG.unreadable("file is not a database", "/home/backups", "/home")]);
  expect(events.filter((e) => e.startsWith("write:"))).toEqual([]);
  expect(events.indexOf("listener.close")).toBeLessThan(events.indexOf("lock.release"));
});

test("newer db stops the start", async () => {
  const { deps, shown } = setup({
    open: () => {
      throw new DbNewer("v9");
    },
  });
  const r = await boot(deps);
  expect(r.status).toBe("failed");
  expect(shown).toEqual([MSG.newer()]);
});

test("print instead of dialog with --foreground", async () => {
  const { deps, shown, printed } = setup({
    open: () => {
      throw new DbNewer("v9");
    },
  });
  deps.flags = { foreground: true };
  await boot(deps);
  expect(shown).toEqual([]);
  expect(printed).toEqual([MSG.newer()]);
});

test("busy port", async () => {
  const { deps, shown } = setup();
  deps.listen = async () => {
    throw Object.assign(new Error("in use"), { code: "EADDRINUSE", port: 47000 });
  };
  const r = await boot(deps);
  expect(r.steps).toEqual(["lock", "listen"]);
  expect(shown).toEqual([MSG.busyPort(47000)]);
});

test("nothing written before the lock; hand-off exits", async () => {
  const { deps, events } = setup({ held: false });
  const r = await boot(deps);
  expect(r).toMatchObject({ status: "handed-off", exitCode: 0, steps: ["lock"] });
  expect(events).toEqual(["lock", "handoff"]);

  const s = setup({ held: false });
  s.deps.flags = { smoke: true };
  const r2 = await boot(s.deps);
  expect(r2).toMatchObject({ status: "handed-off", exitCode: 1 });
  expect(s.events).toEqual(["lock"]);
});
