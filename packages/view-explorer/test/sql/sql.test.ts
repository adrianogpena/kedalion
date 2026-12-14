import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createEditor, type Editor } from "../../../editor/src/editor";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { SqlClient, SqlColumn, SqlLine, SqlRunInput, SqlStatus } from "../../src/sql/client";
import { formatCopy, formatExport } from "../../src/sql/copy";
import { cellDisplay, sqlSettings } from "../../src/sql/format";
import type { TextContext, TextFeatureHandle } from "../../src/text/seams";
import type { ExplorerState } from "../../src/types";

useDom();

let createSqlFeature: typeof import("../../src/sql/feature").createSqlFeature;
beforeAll(async () => {
  await import("../../../nocturne/src/data-table.js?w=explorer-sql" as string);
  ({ createSqlFeature } = await import("../../src/sql/feature"));
});

let handle: TextFeatureHandle | undefined;
let editor: Editor | undefined;
afterEach(() => {
  handle?.destroy();
  editor?.destroy();
  handle = editor = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const COLUMNS: SqlColumn[] = [
  { name: "ID", kind: "number" },
  { name: "NAME", kind: "text" },
  { name: "DAY", kind: "date" },
];
const ROWS = [
  ["1", "a|b", "2026-01-02T00:00:00"],
  ["2", null, null],
];

function setup(text: string, opts: { settings?: Record<string, unknown>; lines?: (sql: string) => SqlLine[]; confirm?: boolean } = {}) {
  const runs: SqlRunInput[] = [];
  const calls: string[] = [];
  const asked: string[] = [];
  const saved: Record<string, unknown>[] = [];
  const notices: string[] = [];
  const copied: string[] = [];
  const status: SqlStatus = { connected: false, pending: false, busy: false, pendingAgeMs: null };
  const lines = opts.lines ?? (() => [{ $columns: COLUMNS }, ...ROWS, { $log: "2 rows, 1 ms.", kind: "info" as const }]);
  const step = (name: string) => async () => {
    calls.push(name);
    status.pending = false;
    return { log: `${name} done` };
  };
  const client: SqlClient = {
    connections: async () => [{ id: "c1", name: "dev" }],
    async run(input, onLine) {
      runs.push(input);
      status.connected = true;
      if (/^update/i.test(input.sql)) Object.assign(status, { pending: true, pendingAgeMs: 0 });
      for (const line of lines(input.sql)) onLine(line);
    },
    cancel: async () => {},
    commit: step("commit"),
    rollback: step("rollback"),
    disconnect: step("disconnect"),
    status: async () => ({ ...status }),
    explain: async () => ({ plan: [{}, {}], text: "PLAN" }),
  };
  const settings = opts.settings ?? {};
  const state = {
    deps: {
      setting: (key: string) => settings[key],
      now: () => 0,
      ask: {
        confirm: async (o: { message: string }) => (asked.push(o.message), { ok: opts.confirm ?? true }),
        file: async () => "C:/p/out",
      },
      notify: { notice: (t: string) => void notices.push(t), errorBar: () => {} },
      call: async (_: string, input: Record<string, unknown>) => (saved.push(input), { path: "C:/p/out", etag: "e" }),
    },
    ui: { state: signal({ connections: { p: "c1" } }), patch: () => {} },
    projects: { get: () => undefined, locate: () => undefined },
    names: { invalidate: () => {} },
  } as unknown as ExplorerState;

  const root = document.createElement("div");
  root.className = "ex-text";
  const toolbar = document.createElement("div");
  const edHost = document.createElement("div");
  const bottom = document.createElement("div");
  root.append(toolbar, edHost, bottom);
  document.body.append(root);
  editor = createEditor(edHost, { value: text, language: "sql" });
  const feature = createSqlFeature(state, { client, copy: async (t) => (copied.push(t), true) });
  const ctx = {
    tabId: "t1",
    buffer: { ref: signal({ project: "p", path: "q.sql" }), text: signal(text) },
    editor,
    bottom: { el: bottom, open: (on: boolean) => void (bottom.hidden = !on) },
    refresh: () => {},
  } as unknown as TextContext;
  handle = feature.mount(ctx);
  toolbar.append(handle.controls!);

  const action = async (id: string) => {
    handle!.actions!().find((a) => a.id === id)!.run();
    await settle();
    await settle();
  };
  const click = async (act: string) => {
    $(`[data-sql="${act}"]`).click();
    await settle();
    await settle();
  };
  const log = () => [...document.querySelectorAll(".ex-sql-log li")].map((li) => li.textContent);
  return { runs, calls, asked, saved, notices, copied, bottom, action, click, log };
}

describe("sql runner", () => {
  test("Run takes the statement at the cursor, Run all runs the file and keeps the last result", async () => {
    const s = setup("select 1 from a;\nselect 2 from b;\n");
    await settle();
    await s.action("sql.run");
    expect(s.runs.map((r) => r.sql)).toEqual(["select 1 from a"]);
    expect(s.runs[0]).toMatchObject({ connection: "c1", maxRows: 1000 });
    expect($("nc-data-table .nc-dt-foot").textContent).toBe("2 rows");

    await s.action("sql.runAll");
    expect(s.runs).toHaveLength(3);
    expect(s.log()).toContain("executed");
  });

  test("a truncated stream logs the first rows notice", async () => {
    const s = setup("select * from a", { lines: () => [{ $columns: COLUMNS }, ...ROWS, { $truncated: true }] });
    await settle();
    await s.action("sql.run");
    expect(s.log()).toContain("Showing the first 2 rows; the result has more.");
  });

  test("Run all stops at the first error", async () => {
    const s = setup("select 1 from a;\nselect 2 from b;", { lines: () => [{ $log: "ORA-00942", kind: "error" }] });
    await settle();
    await s.action("sql.runAll");
    expect(s.runs).toHaveLength(1);
    expect(s.log()).toContain("ORA-00942");
  });

  test("a destructive statement asks once, and cancel runs nothing", async () => {
    const s = setup("delete from a;\ndrop table b;", { confirm: false });
    await settle();
    await s.action("sql.runAll");
    expect(s.asked).toEqual(["This statement may drop data or change every row:\ndelete from a\ndrop table b"]);
    expect(s.runs).toHaveLength(0);
  });

  test("a pending transaction is committed and rolled back", async () => {
    const s = setup("update a set x = 1 where id = 1", { lines: () => [{ $log: "1 row affected, 1 ms. Not committed.", kind: "info" }] });
    await settle();
    await s.action("sql.run");
    expect($("[data-age]").textContent).toBe("Transaction pending · 0 s");
    await s.click("commit");
    expect($<HTMLButtonElement>('[data-sql="commit"]').disabled).toBe(true);

    await s.action("sql.run");
    await s.click("rollback");
    expect(s.calls).toEqual(["commit", "rollback"]);
    expect(s.log()).toContain("rollback done");
  });

  test("Copy uses the copyFormat setting and export writes through files.saveNew", async () => {
    const s = setup("select * from a", { settings: { "data.sql.copyFormat": "tsv" } });
    await settle();
    await s.action("sql.run");
    await s.click("copy");
    expect(s.copied).toEqual(["ID\tNAME\tDAY\n1\ta|b\t2026-01-02 00:00:00\n2\tNULL\tNULL"]);
    expect(s.log()).toContain("copied 2 rows");

    await s.click("csv");
    expect(s.saved[0]).toEqual({ text: "ID,NAME,DAY\r\n1,a|b,2026-01-02T00:00:00\r\n2,,", encoding: "utf8", eol: "LF", target: "C:/p/out" });
    expect(s.notices).toEqual(["Exported 2 rows to C:/p/out"]);
  });
});

describe("copy formats", () => {
  const { results } = sqlSettings(() => undefined as never);
  const copy = (format: Parameters<typeof formatCopy>[0]) => formatCopy(format, COLUMNS, ROWS, results, "select * from s.a where 1=1");

  test("each format", () => {
    expect(copy("csv")).toBe("ID,NAME,DAY\r\n1,a|b,2026-01-02 00:00:00\r\n2,NULL,NULL");
    expect(copy("markdown")).toBe("| ID | NAME | DAY |\n| --- | --- | --- |\n| 1 | a\\|b | 2026-01-02 00:00:00 |\n| 2 | NULL | NULL |");
    expect(JSON.parse(copy("json"))[1]).toEqual({ ID: "2", NAME: null, DAY: null });
    expect(copy("insert").split("\n")[0]).toBe("INSERT INTO s.a (ID, NAME, DAY) VALUES (1, 'a|b', TO_DATE('2026-01-02 00:00:00', 'YYYY-MM-DD HH24:MI:SS'));");
    expect(JSON.parse(formatExport("json", COLUMNS, ROWS))).toHaveLength(2);
  });

  test("display settings", () => {
    const format = { ...results, hideMidnight: true, thousandsSeparator: true };
    expect(cellDisplay("2026-01-02T00:00:00", { kind: "date" }, format)).toBe("2026-01-02");
    expect(cellDisplay("1234567.5", { kind: "number" }, format)).toBe("1,234,567.5");
  });
});
