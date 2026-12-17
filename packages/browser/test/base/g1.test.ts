import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import {
  browserError,
  browserMigrations,
  browserSettings,
  createBrowserStores,
  readBrowserConfig,
} from "../../src/ext/g1";
import { BROWSER_TABLES, type BrowserErrorCode } from "../../src/types";

function fresh() {
  const db = openDb(":memory:");
  for (const m of browserMigrations()) m.up(db);
  return db;
}

describe("browserError", () => {
  test("kind table", () => {
    const table: Record<BrowserErrorCode, string> = {
      no_tab: "notfound",
      unknown_tab: "notfound",
      not_found: "notfound",
      not_owner: "forbidden",
      login_required: "forbidden",
      timeout: "internal",
      nav_failed: "internal",
      browser_unavailable: "internal",
      tabs_pinned: "invalid",
      paused: "invalid",
      dialog_open: "invalid",
      ambiguous: "invalid",
      not_actionable: "invalid",
      invalid_args: "invalid",
      invalid_url: "invalid",
      exists: "invalid",
    };
    for (const [code, kind] of Object.entries(table)) {
      const e = browserError(code as BrowserErrorCode, "msg");
      expect(e.kind).toBe(kind as never);
      expect(e.code).toBe(code);
      expect(e.message).toBe("msg");
    }
  });
});

describe("migration", () => {
  test("creates exactly BROWSER_TABLES, idempotent", () => {
    const db = fresh();
    for (const m of browserMigrations()) m.up(db);
    const names = db
      .all<{ name: string }>("select name from sqlite_master where type = 'table' and name like 'browser_%' order by name")
      .map((r) => r.name);
    expect(names).toEqual([...BROWSER_TABLES].sort());
    const idx = db.all<{ name: string }>("select name from sqlite_master where type = 'index' and tbl_name = 'browser_step'");
    expect(idx.some((i) => i.name === "browser_step_caller")).toBe(true);
    expect(browserMigrations()[0]!.owner).toBe("browser");
  });
});

describe("stores", () => {
  test("favorites keep order, replace and cap at 500", () => {
    const s = createBrowserStores(fresh());
    expect(s.favorites.get()).toEqual([]);
    s.favorites.set(["https://b", "https://a"]);
    expect(s.favorites.get()).toEqual(["https://b", "https://a"]);
    s.favorites.set(["https://c"]);
    expect(s.favorites.get()).toEqual(["https://c"]);
    s.favorites.set(Array.from({ length: 500 }, (_, i) => `https://x/${i}`));
    expect(s.favorites.get().length).toBe(500);
    expect(() => s.favorites.set(Array.from({ length: 501 }, (_, i) => `https://x/${i}`))).toThrow();
    expect(s.favorites.get().length).toBe(500);
  });

  test("targets need one of text/selector/label", () => {
    const s = createBrowserStores(fresh());
    expect(() => s.targets.set("https://a", "go", {})).toThrow();
    expect(() => s.targets.set("https://a", "go", { text: "" })).toThrow();
    s.targets.set("https://a", "go", { selector: "#go" });
    expect(s.targets.get("https://a", "go")).toEqual({ origin: "https://a", name: "go", selector: "#go" });
    s.targets.set("https://a", "go", { label: "Go", text: "Go now" });
    expect(s.targets.get("https://a", "go")).toEqual({ origin: "https://a", name: "go", label: "Go", text: "Go now" });
    s.targets.set("https://b", "x", { text: "X" });
    expect(s.targets.list("https://a").length).toBe(1);
    expect(s.targets.list().length).toBe(2);
    expect(s.targets.remove("https://a", "go")).toBe(true);
    expect(s.targets.remove("https://a", "go")).toBe(false);
  });

  test("notes and extractors: put, update, list, counts, remove", () => {
    const s = createBrowserStores(fresh());
    for (const store of [s.notes, s.extractors]) {
      store.put("https://a", "n1", "one");
      store.put("https://a", "n2", "two");
      store.put("https://b", "n1", "three");
      store.put("https://a", "n1", "uno");
      expect(store.get("https://a", "n1")?.text).toBe("uno");
      expect(store.get("https://a", "n1")?.updatedAt).toBeGreaterThan(0);
      expect(store.get("https://a", "zz")).toBeUndefined();
      expect(store.countFor("https://a")).toBe(2);
      expect(store.count()).toBe(3);
      expect(store.list("https://a").map((r) => r.name)).toEqual(["n1", "n2"]);
      expect(store.list().length).toBe(3);
      expect(store.remove("https://a", "n2")).toBe(true);
      expect(store.remove("https://a", "n2")).toBe(false);
      expect(store.count()).toBe(2);
    }
    expect(s.notes.count()).toBe(2);
  });
});

describe("settings", () => {
  test("defaults when absent", () => {
    expect(readBrowserConfig({})).toEqual({
      maxTabs: 6,
      executable: "",
      home: "about:blank",
      hideAutomation: true,
      ignoreLocalCertErrors: false,
      agentTools: true,
      knowledgeSites: [],
      profiles: [],
      searchUrl: "https://duckduckgo.com/?q=",
    });
  });

  test("valid values are kept, invalid fall back", () => {
    const c = readBrowserConfig({
      browser: {
        maxTabs: 10,
        executable: "C:/e.exe",
        home: "",
        hideAutomation: false,
        ignoreLocalCertErrors: true,
        agentTools: "yes",
        knowledgeSites: ["https://*.a.com"],
        searchUrl: "ftp://x",
      },
    });
    expect(c.maxTabs).toBe(10);
    expect(c.executable).toBe("C:/e.exe");
    expect(c.home).toBe("about:blank");
    expect(c.hideAutomation).toBe(false);
    expect(c.ignoreLocalCertErrors).toBe(true);
    expect(c.agentTools).toBe(true);
    expect(c.knowledgeSites).toEqual(["https://*.a.com"]);
    expect(c.searchUrl).toBe("https://duckduckgo.com/?q=");
    expect(readBrowserConfig({ browser: { maxTabs: 99 } }).maxTabs).toBe(6);
  });

  test("group schema has defaults and rejects bad values", () => {
    const g = browserSettings().browser!;
    const d = g.parse({}) as Record<string, unknown>;
    expect(d.maxTabs).toBe(6);
    expect(Object.keys(d).at(-1)).toBe("profiles");
    expect(d.searchUrl).toBe("https://duckduckgo.com/?q=");
    expect(g.safeParse({ maxTabs: 0 }).success).toBe(false);
    expect(g.safeParse({ searchUrl: "nope" }).success).toBe(false);
    expect(readBrowserConfig({ browser: d })).toEqual(readBrowserConfig({}));
  });
});
