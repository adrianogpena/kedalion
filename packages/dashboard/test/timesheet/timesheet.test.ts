import { beforeAll, describe, expect, test } from "bun:test";
import { TIMESHEET_SLOT_DDL } from "@kedalion/contract/timesheet";
import { createTestSourceCtx, type TestSourceCtx } from "../../src/testing";
import { collapseCopilotWorktree, dayHours, isTracked, makeTicketFinder, NO_TICKET, splitRoots, weekBounds } from "../../src/timesheet/analysis";
import { setIndexerState, timesheetKinds, timesheetSources, type TimesheetConfig, type TimesheetData } from "../../src/ext/g18";

beforeAll(() => {
  process.env.TZ = "Europe/Berlin";
});

const MIN = 60_000;
const at = (day: string, hh: number, mm: number): number => new Date(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00`).getTime();
const minute = (day: string, hh: number, mm: number): number => Math.floor(at(day, hh, mm) / MIN);

const SESSION_DDL = "CREATE TABLE session (id TEXT, account TEXT, path TEXT, custom_title TEXT, ai_title TEXT, prompt_keys TEXT, cwd TEXT)";

const config = (over: Partial<TimesheetConfig> = {}): TimesheetConfig => ({
  roots: "C:/work",
  ticketPattern: "[A-Z][A-Z0-9]+-\\d+",
  includeCopilot: true,
  includeGit: false,
  gitEmail: "",
  idleMinutes: 15,
  ...over,
});

const NOW = at("2026-10-21", 12, 0);
const [MON, TUE, WED] = weekBounds(new Date(NOW)).days as [string, string, string, string, string];

interface Slot {
  file: string;
  source?: string;
  min: number;
  ticket?: string;
  minutes?: number | null;
  session?: string | null;
}

function make(slots: Slot[], sessions: { path: string; cwd?: string | null; custom?: string; ai?: string; prompts?: string[] }[] = [], over: Parameters<typeof createTestSourceCtx>[0] = {}): TestSourceCtx {
  const ctx = createTestSourceCtx({
    now: () => NOW,
    ...over,
    migrate: (db) => {
      db.exec(TIMESHEET_SLOT_DDL);
      db.exec(SESSION_DDL);
    },
  });
  for (const s of slots) {
    ctx.db.run("INSERT INTO timesheet_slot (file, source, ts_minute, ticket, minutes, session_path) VALUES (?, ?, ?, ?, ?, ?)", [
      s.file, s.source ?? "claude", s.min, s.ticket ?? "", s.minutes ?? null, s.session === undefined ? s.file : s.session,
    ]);
  }
  for (const s of sessions) {
    ctx.db.run("INSERT INTO session (id, account, path, custom_title, ai_title, prompt_keys, cwd) VALUES (?, 'a', ?, ?, ?, ?, ?)", [
      s.path, s.path, s.custom ?? null, s.ai ?? null, s.prompts ? JSON.stringify(s.prompts) : null, s.cwd === undefined ? "C:\\work\\app" : s.cwd,
    ]);
  }
  return ctx;
}

const every = (file: string, day: string, from: [number, number], to: [number, number], step: number, ticket = "", source = "claude"): Slot[] => {
  const out: Slot[] = [];
  for (let m = minute(day, ...from); m <= minute(day, ...to); m += step) out.push({ file, source, min: m, ticket });
  return out;
};

async function read(ctx: TestSourceCtx, cfg: TimesheetConfig = config()): Promise<TimesheetData> {
  const src = timesheetSources().find((s) => s.id === "timesheet")!;
  return src.fetch!(cfg, ctx);
}

const hours = (d: TimesheetData, ticket: string, day: string): number | undefined => d.rows.find((r) => r.ticket === ticket)?.cells.find((c) => c.day === day)?.hours;

describe("pure rules", () => {
  test("roots: normalised, whole segments, case-insensitive", () => {
    expect(splitRoots("/c/work\n/mnt/d/x/\n\nE:\\a")).toEqual(["C:/work", "D:/x/", "E:/a"]);
    expect(isTracked("c:\\WORK\\app", ["C:/work"])).toBe(true);
    expect(isTracked("C:/work", ["C:/work/"])).toBe(true);
    expect(isTracked("C:/workshop/app", ["C:/work"])).toBe(false);
    expect(collapseCopilotWorktree("C:/w/copilot-worktrees/repo/slug")).toBe("C:/w/repo");
  });

  test("ticket finder", () => {
    const find = makeTicketFinder("[A-Z][A-Z0-9]+-\\d+");
    expect(find("feature/ab-12-x")).toBe("AB-12");
    expect(find("main")).toBeNull();
    expect(makeTicketFinder("(")("x")).toBeNull();
  });

  test("dayHours: break, parallel minute, last slot 0, 0 h entry", () => {
    const rec = (m: number, ticket: string | null) => ({ minute: m, ticket });
    const h = dayHours([rec(0, "A-1"), rec(10, "A-1"), rec(10, "B-1"), rec(30, "B-1"), rec(35, "C-1")], 15);
    expect(h.get("A-1")).toBeCloseTo(10 / 60, 5);
    expect(h.has("B-1")).toBe(true);
    expect(h.get("B-1")).toBeCloseTo(5 / 60, 5);
    expect(h.get("C-1")).toBe(0);
    expect(dayHours([rec(0, null)], 15).get(NO_TICKET)).toBe(0);
  });
});

describe("timesheet source", () => {
  test("missing tables give an empty week", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW });
    const d = await read(ctx);
    expect(d.rows).toEqual([]);
    expect(d.week.days).toHaveLength(5);
    expect(d.state).toBe("ok");
  });

  test("no roots", async () => {
    const d = await read(make([]), config({ roots: "" }));
    expect(d.noRoots).toBe(true);
    expect(d.rows).toEqual([]);
  });

  test("parallel files count once; per-day totals; week total", async () => {
    const slots = [...every("f1", MON, [9, 0], [10, 0], 2, "feature/AB-1"), ...every("f2", MON, [9, 0], [10, 0], 2, "feature/AB-1")];
    const d = await read(make(slots, [{ path: "f1" }, { path: "f2" }]));
    expect(hours(d, "AB-1", MON)).toBe(1);
    expect(d.dayTotals[0]).toBe(1);
    expect(d.total).toBe(1);
    expect(d.rows[0]!.cells).toHaveLength(5);
  });

  test("a single slot shows a 0 h entry; rows sort by total, no ticket last", async () => {
    const slots = [
      ...every("f1", MON, [9, 0], [9, 30], 5, "AB-1"),
      ...every("f2", TUE, [9, 0], [10, 0], 5, "CD-2"),
      { file: "f3", min: minute(WED, 9, 0), ticket: "ZZ-9" },
      ...every("f4", WED, [14, 0], [16, 0], 5, ""),
    ];
    const d = await read(make(slots, ["f1", "f2", "f3", "f4"].map((path) => ({ path }))));
    expect(d.rows.map((r) => r.ticket)).toEqual(["CD-2", "AB-1", "ZZ-9", NO_TICKET]);
    expect(hours(d, "ZZ-9", WED)).toBe(0);
  });

  test("outside roots and copilot off are skipped", async () => {
    const slots = [...every("f1", MON, [9, 0], [10, 0], 5, "AB-1"), ...every("f2", MON, [9, 0], [10, 0], 5, "CD-1", "copilot")];
    const ctx = make(slots, [{ path: "f1", cwd: "C:/workshop/x" }, { path: "f2", cwd: "C:/work/y" }]);
    expect((await read(ctx)).rows.map((r) => r.ticket)).toEqual(["CD-1"]);
    expect((await read(ctx, config({ includeCopilot: false }))).rows).toEqual([]);
  });

  test("import rows stand alone on their day and skip roots", async () => {
    const slots = [
      ...every("f1", MON, [9, 0], [10, 0], 5, "AB-1"),
      { file: `import:${MON}`, source: "import", min: minute(MON, 0, 0), ticket: "IM-1", minutes: 90, session: null },
      { file: `import:${MON}`, source: "import", min: minute(MON, 0, 0), ticket: "", minutes: 30, session: null },
    ];
    const d = await read(make(slots, [{ path: "f1" }]), config({ roots: "D:/other" }));
    expect(hours(d, "IM-1", MON)).toBe(1.5);
    expect(hours(d, NO_TICKET, MON)).toBe(0.5);
    expect(d.rows.find((r) => r.ticket === "AB-1")).toBeUndefined();
  });

  test("UTF-8 is no ticket unless its prefix is known; known by branch elsewhere", async () => {
    const mk = (extra: Slot[] = []) =>
      make([...every("f1", MON, [9, 0], [10, 0], 5, "main"), ...extra], [{ path: "f1", prompts: ["check UTF-8 handling"] }, { path: "f2" }]);
    expect((await read(mk())).rows.map((r) => r.ticket)).toEqual([NO_TICKET]);
    const d = await read(mk(every("f2", TUE, [9, 0], [9, 30], 5, "UTF-3")));
    expect(hours(d, "UTF-8", MON)).toBe(1);
  });

  test("known prefixes from the ticket-keys source", async () => {
    const ctx = make(every("f1", MON, [9, 0], [10, 0], 5, "main"), [{ path: "f1", ai: "fix ZK-7 now" }]);
    expect((await read(ctx)).rows.map((r) => r.ticket)).toEqual([NO_TICKET]);
    const real = ctx.subscribe;
    ctx.subscribe = (topic, l) => {
      if (topic === "ticket-keys:-") l({ keys: ["ZK-1"], prefixes: ["ZK"] });
      return real(topic, l);
    };
    expect((await read(ctx)).rows.map((r) => r.ticket)).toEqual(["ZK-7"]);
    ctx.subscribe = () => {
      throw new Error("no");
    };
    expect((await read(ctx)).rows.map((r) => r.ticket)).toEqual([NO_TICKET]);
  });

  test("custom title beats main branch; main branch fills slots without branch", async () => {
    const slots = [...every("f1", MON, [9, 0], [9, 10], 5, "AB-1"), ...every("f1", MON, [9, 15], [9, 30], 5, "")];
    const d = await read(make(slots, [{ path: "f1" }]));
    expect(d.rows.map((r) => r.ticket)).toEqual(["AB-1"]);
    const d2 = await read(make(slots, [{ path: "f1", custom: "CU-5 work" }]));
    expect(d2.rows.map((r) => r.ticket).sort()).toEqual(["AB-1", "CU-5"]);
  });

  test("idle change recomputes", async () => {
    const slots = [{ file: "f1", min: minute(MON, 9, 0), ticket: "AB-1" }, { file: "f1", min: minute(MON, 9, 30), ticket: "AB-1" }];
    const ctx = make(slots, [{ path: "f1" }]);
    expect(hours(await read(ctx), "AB-1", MON)).toBe(0);
    expect(hours(await read(ctx, config({ idleMinutes: 30 })), "AB-1", MON)).toBe(0.5);
  });

  test("DST: the week after the autumn change keeps local days", async () => {
    const now = at("2026-10-28", 12, 0);
    const days = weekBounds(new Date(now)).days;
    expect(days[0]).toBe("2026-10-26");
    const slots = [
      ...every("f1", "2026-10-26", [0, 0], [1, 0], 10, "AB-1"),
      { file: "f2", min: minute("2026-10-25", 23, 55), ticket: "OLD-1" },
    ];
    const d = await read(make(slots, [{ path: "f1" }, { path: "f2" }], { now: () => now }));
    expect(hours(d, "AB-1", "2026-10-26")).toBeCloseTo(1, 1);
    expect(d.rows.find((r) => r.ticket === "OLD-1")).toBeUndefined();
  });

  test("state comes from setIndexerState", async () => {
    setIndexerState(() => "indexing");
    expect((await read(make([]))).state).toBe("indexing");
    setIndexerState(() => "ok");
  });
});

describe("git", () => {
  test("commits count per day for known tickets; emails escaped; failures ignored", async () => {
    const calls: string[][] = [];
    const slots = every("f1", MON, [9, 0], [10, 0], 5, "AB-1");
    const ctx = make(slots, [{ path: "f1", cwd: "C:/work/app" }], {
      run: async (_cmd, args) => {
        calls.push([...(args as string[])]);
        const a = args as string[];
        if (a.includes("rev-parse")) return { code: 0, stdout: "C:/work/app\n", stderr: "", timedOut: false, capped: false, aborted: false };
        if (a.includes("config")) return { code: 0, stdout: "me@x.org\n", stderr: "", timedOut: false, capped: false, aborted: false };
        return { code: 0, stdout: `${MON}|AB-1 fix\n${TUE}|AB-1 more\n${TUE}|nothing\n`, stderr: "", timedOut: false, capped: false, aborted: false };
      },
    });
    const d = await read(ctx, config({ includeGit: true }));
    const row = d.rows.find((r) => r.ticket === "AB-1")!;
    expect(row.commits).toBe(2);
    expect(row.cells[1]!.commits).toBe(1);
    expect(row.cells[1]!.hours).toBe(0);
    const log = calls.find((c) => c.includes("log"))!;
    expect(log).toContain("--author=me@x\\.org");
    const failing = make(slots, [{ path: "f1", cwd: "C:/work/app" }], { run: async () => Promise.reject(new Error("no git")) });
    expect(hours(await read(failing, config({ includeGit: true })), "AB-1", MON)).toBe(1);
  });

  test("git-email action", async () => {
    const src = timesheetSources().find((s) => s.id === "git-email")!;
    const ctx = createTestSourceCtx({ run: async () => ({ code: 0, stdout: "a@b.c\n", stderr: "", timedOut: false, capped: false, aborted: false }) });
    expect(await src.actions!["git-email"]!(undefined, {}, ctx)).toBe("a@b.c");
    expect(src.fetch).toBeUndefined();
    const bad = createTestSourceCtx({});
    expect(await src.actions!["git-email"]!(undefined, {}, bad)).toBe("");
  });

  test("kind", () => {
    const [k] = timesheetKinds();
    expect(k!.id).toBe("timesheet");
    expect(k!.allowMultiple).toBe(false);
  });
});
