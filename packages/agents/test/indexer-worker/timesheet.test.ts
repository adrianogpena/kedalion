import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { scanCopilot, scanTimesheet, writeTimesheetSlots } from "../../src/ext/g13";

const line = (o: unknown) => JSON.stringify(o);
const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => new Date(y, mo - 1, d, h, mi, s).toISOString();
const minuteOf = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime() / 60000;

interface Slot {
  file: string;
  source: string;
  ts_minute: number;
  ticket: string;
  minutes: number | null;
  session_path: string | null;
}

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const root = mkdtempSync(join(tmpdir(), "ts-"));
  return { db, root, slots: (where = "1=1") => db.all<Slot>(`SELECT * FROM timesheet_slot WHERE ${where} ORDER BY file, ts_minute`), done: () => rmSync(root, { recursive: true, force: true }) };
}

describe("writeTimesheetSlots", () => {
  test("one row per minute with the latest branch; replaced per (file, day); import rows untouched", () => {
    const s = setup();
    s.db.run("INSERT INTO timesheet_slot (file, source, ts_minute, ticket, minutes, session_path) VALUES ('import:2026-12-01', 'import', ?, 'VWDE-1', 90, NULL)", [minuteOf(2026, 12, 1, 0, 0)]);
    const first = [
      line({ timestamp: at(2026, 12, 1, 9, 0), gitBranch: "feature/VWDE-1" }),
      line({ timestamp: at(2026, 12, 1, 9, 0, 30), gitBranch: "feature/VWDE-2" }),
      line({ timestamp: at(2026, 12, 1, 9, 5) }),
      line({ timestamp: at(2026, 12, 2, 8, 0) }),
      "garbage",
      line({ type: "summary" }),
    ];
    expect(writeTimesheetSlots(s.db, "f.jsonl", "claude", "f.jsonl", first)).toBe(3);
    expect(s.slots("source = 'claude'").map((r) => [r.ts_minute, r.ticket, r.minutes, r.session_path])).toEqual([
      [minuteOf(2026, 12, 1, 9, 0), "feature/VWDE-2", null, "f.jsonl"],
      [minuteOf(2026, 12, 1, 9, 5), "feature/VWDE-2", null, "f.jsonl"],
      [minuteOf(2026, 12, 2, 8, 0), "feature/VWDE-2", null, "f.jsonl"],
    ]);
    writeTimesheetSlots(s.db, "f.jsonl", "claude", "f.jsonl", [line({ timestamp: at(2026, 12, 1, 10, 0), gitBranch: "main" })]);
    expect(s.slots("source = 'claude'").map((r) => [r.ts_minute, r.ticket])).toEqual([
      [minuteOf(2026, 12, 1, 10, 0), "main"],
      [minuteOf(2026, 12, 2, 8, 0), "feature/VWDE-2"],
    ]);
    expect(s.slots("source = 'import'")).toHaveLength(1);
    expect(s.slots("source = 'import'")[0]?.minutes).toBe(90);
    s.done();
  });

  test("the ticket is cut at 200 chars", () => {
    const s = setup();
    writeTimesheetSlots(s.db, "f", "claude", "f", [line({ timestamp: at(2026, 12, 1, 9, 0), gitBranch: "x".repeat(300) })]);
    expect(s.slots()[0]?.ticket).toHaveLength(200);
    s.done();
  });
});

describe("scanTimesheet", () => {
  test("claude and subagent files; the subagent row points at the parent session path; unchanged files are skipped", async () => {
    const s = setup();
    const acc = join(s.root, "acc");
    const proj = join(acc, "projects", "C--proj");
    const sid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mkdirSync(join(proj, sid, "subagents"), { recursive: true });
    const main = join(proj, `${sid}.jsonl`);
    const sub = join(proj, sid, "subagents", "agent-1.jsonl");
    writeFileSync(main, line({ timestamp: at(2026, 12, 1, 9, 0), gitBranch: "VWDE-7", cwd: "C:/proj" }) + "\n");
    writeFileSync(sub, line({ timestamp: at(2026, 12, 1, 9, 1), gitBranch: "VWDE-7" }) + "\n");
    const memory = new Map<string, string>();
    expect(await scanTimesheet(s.db, [{ id: "a", dir: acc }], memory)).toBe(2);
    const rows = s.slots();
    expect(rows.map((r) => [r.file, r.session_path])).toEqual([
      [main, main],
      [sub, main],
    ]);
    expect(await scanTimesheet(s.db, [{ id: "a", dir: acc }], memory)).toBe(0);
    s.done();
  });
});

describe("scanCopilot", () => {
  test("branch, else name, else summary is the ticket; the session row has account copilot; no folder no rows", async () => {
    const s = setup();
    const root = join(s.root, ".copilot", "session-state");
    const mk = (id: string, yaml: string) => {
      mkdirSync(join(root, id), { recursive: true });
      writeFileSync(join(root, id, "workspace.yaml"), yaml);
      writeFileSync(join(root, id, "events.jsonl"), line({ timestamp: at(2026, 12, 3, 14, 0) }) + "\n" + line({ timestamp: at(2026, 12, 3, 14, 1) }) + "\n");
    };
    mk("c1", "cwd: C:/proj\nbranch: feature/VWDE-9\nname: n\n");
    mk("c2", "cwd: C:/proj\nsummary: |-\n  Fix the\n  thing\n");
    mkdirSync(join(root, "empty"), { recursive: true });
    expect(await scanCopilot(s.db, s.root, Date.now())).toBe(2);
    const rows = s.slots("source = 'copilot'");
    expect(rows.map((r) => r.ticket).sort()).toEqual(["Fix the thing", "Fix the thing", "feature/VWDE-9", "feature/VWDE-9"]);
    expect(rows.every((r) => r.session_path === r.file)).toBe(true);
    expect(s.db.get<{ n: number }>("SELECT COUNT(*) n FROM session WHERE account = 'copilot'")?.n).toBe(2);
    s.done();
  });
});
