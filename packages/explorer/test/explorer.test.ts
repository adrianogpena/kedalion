import { describe, expect, test } from "bun:test";
import { createTestModuleContext } from "@kedalion/core/testing";
import { z } from "zod";
import {
  createJournal,
  explorerMigration1,
  explorerModule,
  getLayout,
  journalHash,
  journalHolder,
  rewriteWindow,
  setFlushAsker,
  setLayout,
  editorGroup,
  explorerGroup,
  explorerRoutes,
} from "../src";

const explorer = explorerGroup.explorer;
const editor = editorGroup.editor;

function fresh() {
  const mctx = createTestModuleContext({ modules: [explorerModule] });
  mctx.db.exec("create table runtime_state (key text primary key, value text, updated_at integer)");
  explorerMigration1.up(mctx.db);
  return mctx;
}

describe("settings", () => {
  test("defaults", () => {
    const e = explorer.parse({}) as Record<string, unknown>;
    expect(e.previewTabs).toBe(true);
    expect(e.autoSave).toBe("afterDelay");
    expect(e["markdown.readingWidth"]).toBe("70%");
    expect(e.exclude).toEqual(["**/.git", "**/.DS_Store", "**/Thumbs.db"]);
    expect(Object.keys(e.nestingPatterns as object)).toHaveLength(6);
    expect(editor.parse({})).toMatchObject({ tabSize: 4, fontSize: 12.5, cursorStyle: "underline" });
  });

  test("nestingPatterns rules", () => {
    expect(explorer.safeParse({ nestingPatterns: { "a*b*": "x" } }).success).toBe(false);
    expect(explorer.safeParse({ nestingPatterns: { " ": "x" } }).success).toBe(false);
    expect(explorer.safeParse({ nestingPatterns: { "*.ts": "a*b*, c" } }).success).toBe(false);
    const ok = explorer.parse({ nestingPatterns: { " *.ts ": "${capture}.js" } }) as { nestingPatterns: Record<string, string> };
    expect(Object.keys(ok.nestingPatterns)).toEqual(["*.ts"]);
  });

  test("fileAssociations.as", () => {
    const ok = explorer.parse({ fileAssociations: [{ pattern: "Dockerfile*", as: ".TXT" }] }) as { fileAssociations: { as: string }[] };
    expect(ok.fileAssociations[0]!.as).toBe("txt");
    expect(explorer.safeParse({ fileAssociations: [{ pattern: "a", as: "bad ext" }] }).success).toBe(false);
    expect(explorer.safeParse({ fileAssociations: [{ pattern: "a/b", as: "ts" }] }).success).toBe(false);
  });

  test("readingWidth forms", () => {
    const w = (v: unknown) => explorer.safeParse({ "markdown.readingWidth": v }).success;
    expect(w("comfortable")).toBe(true);
    expect(w("full")).toBe(true);
    expect(w("50%")).toBe(true);
    expect(w("100%")).toBe(true);
    expect(w("49%")).toBe(false);
    expect(w("101%")).toBe(false);
    expect(w(40)).toBe(true);
    expect(w(120)).toBe(true);
    expect(w(121)).toBe(false);
    expect(w("wide")).toBe(false);
  });

  test("module registers both groups", () => {
    expect(Object.keys(explorerModule.settings)).toEqual(["explorer", "editor"]);
    expect(z.strictObject({}).safeParse({}).success).toBe(true);
  });
});

describe("migration and layout", () => {
  test("migration is idempotent and the layout round trips", () => {
    const mctx = fresh();
    explorerMigration1.up(mctx.db);
    expect(getLayout(mctx.db)).toBeNull();
    setLayout(mctx.db, { focused: "p1", panes: [] });
    setLayout(mctx.db, { focused: "p2", panes: [{ id: "p2" }] });
    expect(getLayout(mctx.db)).toEqual({ focused: "p2", panes: [{ id: "p2" }] });
    expect(mctx.db.all("select id from explorer_layout")).toHaveLength(1);
    mctx.dispose();
  });
});

describe("journal", () => {
  test("put, list, delete and hash key", () => {
    const mctx = fresh();
    const j = createJournal(mctx.db);
    const entry = { project: "p", path: "src/a.ts", draft: "x", window: "main" };
    j.put("t1", entry);
    j.put("u1", { untitled: { lang: "ts", target: "" }, draft: "y" });
    const key = `explorer.journal.${journalHash(entry, "t1")}`;
    expect(key).toMatch(/^explorer\.journal\.[0-9a-f]{16}$/);
    expect(mctx.db.get("select key from runtime_state where key = ?", [key])).toBeTruthy();
    expect(j.list().map((e) => e.tabId).sort()).toEqual(["t1", "u1"]);
    j.put("t1", { ...entry, draft: "xx" });
    expect(j.count()).toBe(2);
    j.delete("t1");
    expect(j.list().map((e) => e.tabId)).toEqual(["u1"]);
    const again = createJournal(mctx.db);
    again.rebuild();
    again.delete("u1");
    expect(again.count()).toBe(0);
    mctx.dispose();
  });

  test("5 MB limit", () => {
    const mctx = fresh();
    const j = createJournal(mctx.db);
    expect(() => j.put("t1", { project: "p", path: "a", draft: "x".repeat(5_000_001) })).toThrow("Invalid request.");
    expect(() => j.put("t1", { project: "p", path: "a", draft: "x".repeat(4_900_000) })).not.toThrow();
    mctx.dispose();
  });

  test("rewriteWindow", () => {
    const mctx = fresh();
    const j = createJournal(mctx.db);
    journalHolder.set(j);
    j.put("t1", { project: "p", path: "a", window: "main" });
    j.put("t2", { project: "p", path: "b", window: "main" });
    rewriteWindow("pop1");
    expect(j.list().map((e) => e.window)).toEqual(["pop1", "pop1"]);
    mctx.dispose();
  });

  test("routes are served", () => {
    expect(explorerRoutes.map((r) => r.def.id).sort()).toEqual([
      "explorer.journal.delete",
      "explorer.journal.list",
      "explorer.journal.put",
      "explorer.layout.get",
      "explorer.layout.set",
    ]);
    expect(explorerRoutes.find((r) => r.def.id === "explorer.journal.put")!.def.bodyCap).toBe(16_000_000);
  });
});

describe("onQuit", () => {
  test("asks once with 2000 and survives a rejecting asker", async () => {
    const calls: number[] = [];
    setFlushAsker(async (ms) => void calls.push(ms));
    await explorerModule.onQuit!();
    expect(calls).toEqual([2000]);
    setFlushAsker(async () => {
      throw new Error("no window");
    });
    await explorerModule.onQuit!();
    setFlushAsker(async () => {});
  });
});
