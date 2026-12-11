import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { finishConfig, readOldSecrets, readSeed, settingsSources } from "../../src/import/settings";
import type { ImportContext, ImportHelpers } from "../../src/import/types";
import { fakeVault, type TempHome, tempHome } from "./helpers";

const KEYS = [
  "general.port",
  "general.startScreen",
  "general.browser",
  "appearance.depth",
  "appearance.zoom",
  "appearance.reduceMotion",
  "links.openIn",
  "links.scopes",
  "keyboard.chordTimeout",
  "keybindings",
  "editor.fontSize",
  "editor.wordWrap",
  "explorer.fileAssociations",
  "explorer.sidebarSide",
  "explorer.confirmCloseDirty",
  "explorer.restoreTabs",
  "explorer.exclude",
  "explorer.diffMode",
  "explorer.gitDecorations",
  "explorer.curlEnvironment",
  "explorer.markdown.defaultMode",
  "explorer.markdown.toc",
  "data.sql.maxRows",
  "data.sql.results.maxColumnWidth",
  "data.sql.format.keywordCase",
  "terminal.defaultProfile",
  "terminal.cwd",
  "terminal.fontSize",
  "terminal.profiles",
  "terminal.shellPaths",
  "agents.claudeCommand",
  "agents.usage.cache",
  "usage.show",
  "usage.context.warn",
  "usage.context.crit",
  "browser.executable",
  "dashboard.tickets.referenceLabel",
  "usage.currency",
];

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

function helpers(approvals: string[] = []): ImportHelpers {
  return {
    configKeys: () => KEYS,
    panel: () => undefined,
    approvalHashes: () => approvals,
    parseConfig(value) {
      const issues: { path: string; message: string }[] = [];
      const fs = (value.editor as { fontSize?: unknown } | undefined)?.fontSize;
      if (fs !== undefined && (typeof fs !== "number" || fs > 100)) issues.push({ path: "editor.fontSize", message: "too big" });
      const profiles = (value.terminal as { profiles?: { args?: unknown }[] } | undefined)?.profiles ?? [];
      profiles.forEach((p, i) => {
        if (p.args !== undefined && !Array.isArray(p.args)) issues.push({ path: `terminal.profiles.${i}.args`, message: "must be an array" });
      });
      return issues.length ? { ok: false, issues } : { ok: true, value };
    },
  };
}

let homes: TempHome[] = [];
afterEach(() => {
  for (const h of homes) h.cleanup();
  homes = [];
});
const mk = (prefix?: string) => {
  const h = tempHome(prefix);
  homes.push(h);
  return h;
};

function context(home: string, opts: { from?: string; seed?: Record<string, unknown>; approvals?: string[] } = {}) {
  const dropped: { path: string; message: string }[] = [];
  const ctx: ImportContext = {
    db: undefined as never,
    home,
    from: opts.from ?? home,
    vault: fakeVault(),
    helpers: helpers(opts.approvals),
    now: () => 1000,
    secret: () => undefined,
    seed: opts.seed ?? {},
    config: {},
    ids: { set() {}, get: () => undefined },
    drop: (path, message) => dropped.push({ path, message }),
    newId: () => "0".repeat(12),
  };
  return { ctx, dropped };
}

async function importSettings(ctx: ImportContext, json: unknown) {
  const source = settingsSources()[0]!;
  const write = await source.prepare(json, ctx);
  return write();
}

const readConfig = (home: string) => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

describe("settings.json key map", () => {
  test("maps every row type", async () => {
    const h = mk();
    const { ctx, dropped } = context(h.home);
    const counts = await importSettings(ctx, {
      port: 80,
      theme: "light",
      zoom: 9,
      general: { startScreen: "gone", browser: "edge", confirmCloseDirty: false, toastDuration: 5 },
      links: { openIn: "app", scopes: { a: 1 } },
      keyboard: { chordTimeout: 2000 },
      keybindings: { "x.y": ["ctrl+k"], bad: "nope" },
      appearance: { reduceMotion: true, editorFontSize: 14, editorFontFamily: "Mono", appIcon: "x" },
      editor: { wordWrap: "on", mystery: 1 },
      files: { restoreTabs: true, exclude: ["a/{b,c}", "d"], markdownToc: true, wrapLines: true },
      markdown: { defaultMode: "wysiwyg", zoom: 2, headingLinks: true },
      git: { diffMode: "inline", explorerDecorations: true },
      fileAssociations: { md: "x" },
      window: { sidebarSide: "right", statusBar: true },
      explorer: { sizes: [1], tabs: [], other: 1 },
      workbench: { maxRows: 100, results: { maxColumnWidth: 50 }, format: { keywordCase: "upper" }, doc: 1, historySize: 5 },
      rest: { environment: "env1", other: 1 },
      terminal: {
        defaultProfile: "kedalion",
        shell: "pwsh",
        defaultCwd: "~/work",
        fontSize: 12,
        fontFamily: "x",
        profiles: [{ id: "kedalion" }, { id: "p1", name: "P", command: "c", extra: 1 }],
      },
      agents: { claudeCommand: "claude", restoreSessions: true, "usage.show": true, "usage.context.warnAt": 30, "usage.context.critAt": 60, "usage.position": "x", "usage.showCost": true },
      browser: { executable: "C:/b.exe", junk: 1 },
      navCollapsed: true,
      dashboardLayouts: [],
      autostart: true,
      unknownTop: 1,
    });
    const c = ctx.config as any;
    expect(c.general).toEqual({ port: 27610, startScreen: "dashboard", browser: "edge" });
    expect(c.appearance).toEqual({ depth: "paper", zoom: 3, reduceMotion: "on" });
    expect(c.links).toEqual({ openIn: "app", scopes: { a: 1 } });
    expect(c.keybindings).toEqual({ "x.y": ["ctrl+k"] });
    expect(c.editor).toEqual({ wordWrap: "on", fontSize: 14 });
    expect(c.explorer.exclude).toEqual(["a/b", "a/c", "d"]);
    expect(c.explorer.markdown).toEqual({ toc: true, defaultMode: "rich" });
    expect(c.explorer).toMatchObject({ sidebarSide: "right", confirmCloseDirty: false, diffMode: "inline", gitDecorations: true, curlEnvironment: "env1", restoreTabs: true, fileAssociations: { md: "x" } });
    expect(c.data.sql).toEqual({ maxRows: 100, results: { maxColumnWidth: 50 }, format: { keywordCase: "upper" } });
    expect(c.terminal.defaultProfile).toBe("auto");
    expect(c.terminal.cwd).toBe(`${homedir().replace(/[\\/]+$/, "")}/work`);
    expect(c.terminal.profiles).toEqual([{ id: "p1", name: "P", command: "c" }]);
    expect(c.agents).toEqual({ claudeCommand: "claude" });
    expect(c.usage).toEqual({ show: true, context: { warn: 30, crit: 60 } });
    expect(c.browser).toEqual({ executable: "C:/b.exe" });
    const lines = dropped.map((d) => d.path).sort();
    expect(lines).toEqual(["settings.json:editor.mystery", "settings.json:explorer.other", "settings.json:keybindings.bad", "settings.json:browser.junk", "settings.json:unknownTop"].sort());
    expect(dropped.every((d) => d.message === "not a setting" || d.message === "invalid value")).toBe(true);
    expect(counts.written).toBeGreaterThan(20);
  });

  test("port fallback, theme and shell fallback", async () => {
    const h = mk();
    const a = context(h.home);
    await importSettings(a.ctx, { port: 0, theme: "system", terminal: { shell: "zsh" } });
    expect((a.ctx.config as any).general.port).toBe(27610);
    expect((a.ctx.config as any).appearance.depth).toBe("auto");
    expect((a.ctx.config as any).terminal.defaultProfile).toBe("zsh");
    const b = context(h.home);
    await importSettings(b.ctx, { port: 4000, theme: "purple", zoom: "big", terminal: { defaultProfile: "p1", profiles: [{ id: "p1" }] } });
    expect((b.ctx.config as any).general.port).toBe(4000);
    expect((b.ctx.config as any).terminal.defaultProfile).toBe("p1");
    expect(b.dropped.map((d) => d.path).sort()).toEqual(["settings.json:theme", "settings.json:zoom"]);
  });
});

describe("finishConfig", () => {
  test("a run that changed nothing writes nothing", async () => {
    const h = mk();
    const { ctx } = context(h.home);
    await finishConfig(ctx);
    expect(existsSync(join(h.home, "config.json"))).toBe(false);
    expect(existsSync(join(h.home, "config.json.pre-import.bak"))).toBe(false);
    expect(existsSync(join(h.home, "agents", "approved-hooks.json"))).toBe(false);
  });

  test("a seed fills unset keys and never overwrites", async () => {
    const h = mk();
    const { ctx } = context(h.home, { seed: { "usage.currency": "EUR", "usage.show": false, "dashboard.tickets": { referenceLabel: "PCR" }, "panel.ticketPattern": "x" } });
    ctx.config = { usage: { show: true } };
    await finishConfig(ctx);
    expect(readConfig(h.home)).toEqual({ usage: { show: true, currency: "EUR" }, dashboard: { tickets: { referenceLabel: "PCR" } } });
  });

  test("an invalid value is dropped with a report line, the rest is written", async () => {
    const h = mk();
    const { ctx, dropped } = context(h.home);
    ctx.config = { editor: { fontSize: 500, wordWrap: "on" }, terminal: { profiles: [{ id: "a" }, { id: "b", args: "x" }] } };
    await finishConfig(ctx);
    expect(readConfig(h.home)).toEqual({ editor: { wordWrap: "on" }, terminal: { profiles: [{ id: "a" }] } });
    expect(dropped).toEqual([
      { path: "config.json:editor.fontSize", message: "too big" },
      { path: "config.json:terminal.profiles.1.args", message: "must be an array" },
    ]);
  });

  test("an existing config is copied first and its valid values are kept", async () => {
    const h = mk();
    h.write("config.json", { general: { startScreen: "agents" }, editor: { wordWrap: "off" } });
    const { ctx } = context(h.home);
    ctx.config = { editor: { fontSize: 14 } };
    await finishConfig(ctx);
    expect(readConfig(h.home)).toEqual({ general: { startScreen: "agents" }, editor: { wordWrap: "off", fontSize: 14 } });
    expect(JSON.parse(readFileSync(join(h.home, "config.json.pre-import.bak"), "utf8")).editor).toEqual({ wordWrap: "off" });
  });

  test("an unchanged existing config is not rewritten", async () => {
    const h = mk();
    h.write("config.json", { editor: { fontSize: 14 } });
    const { ctx } = context(h.home);
    ctx.config = { editor: { fontSize: 14 } };
    await finishConfig(ctx);
    expect(existsSync(join(h.home, "config.json.pre-import.bak"))).toBe(false);
  });

  test("approvals are appended once, with the source hashes", async () => {
    const h = mk();
    const from = mk();
    from.write("agents/approved-hooks.json", { sha256: [HASH_B, "bad", HASH_A] });
    h.write("agents/approved-hooks.json", { sha256: [HASH_A] });
    const { ctx } = context(h.home, { from: from.home, approvals: [HASH_C, HASH_C] });
    ctx.config = { editor: { fontSize: 14 } };
    await finishConfig(ctx);
    const file = join(h.home, "agents", "approved-hooks.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ sha256: [HASH_A, HASH_C, HASH_B] });
    const before = readFileSync(file, "utf8");
    await finishConfig(ctx);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("source and target home equal: the same file gets the approvals", async () => {
    const h = mk();
    h.write("agents/approved-hooks.json", { sha256: [HASH_A] });
    const { ctx } = context(h.home, { approvals: [HASH_B] });
    ctx.config = { editor: { fontSize: 14 } };
    await finishConfig(ctx);
    expect(JSON.parse(readFileSync(join(h.home, "agents", "approved-hooks.json"), "utf8"))).toEqual({ sha256: [HASH_A, HASH_B] });
  });
});

describe("secrets and seed", () => {
  const blob = (s: string) => Buffer.from(s).toString("base64");
  const decrypt = (b: Uint8Array) => {
    const s = Buffer.from(b).toString();
    return s.startsWith("bad") ? undefined : new Uint8Array(Buffer.from(`plain:${s}`));
  };

  test("decrypts per blob and lists the unreadable refs", () => {
    const h = mk();
    h.write("secrets.json", { version: 1, items: { "a:1:token": blob("x"), "b:2:key": blob("bad1") } });
    const r = readOldSecrets(h.home, decrypt);
    expect(r.corrupt).toBe(false);
    expect([...r.values]).toEqual([["a:1:token", "plain:x"]]);
    expect(r.unreadable).toEqual(["b:2:key"]);
  });

  test("a decrypt that throws counts as unreadable", () => {
    const h = mk();
    h.write("secrets.json", { version: 1, items: { r: blob("x") } });
    expect(readOldSecrets(h.home, () => { throw new Error("boom"); }).unreadable).toEqual(["r"]);
  });

  test("missing file is empty; another shape or bad JSON is corrupt", () => {
    const h = mk();
    expect(readOldSecrets(h.home, decrypt)).toEqual({ values: new Map(), unreadable: [], corrupt: false });
    h.write("secrets.json", { version: 2, items: {} });
    expect(readOldSecrets(h.home, decrypt).corrupt).toBe(true);
    h.write("secrets.json", { version: 1, items: { "bad ref!": blob("x") } });
    expect(readOldSecrets(h.home, decrypt).corrupt).toBe(true);
    h.write("secrets.json", "{nope");
    expect(readOldSecrets(h.home, decrypt).corrupt).toBe(true);
  });

  test("seed: absent is empty, corrupt is reported", () => {
    const h = mk();
    const lines: string[] = [];
    expect(readSeed(h.home, (p) => lines.push(p))).toEqual({});
    expect(lines).toEqual([]);
    h.write("import-seed.json", { "usage.currency": "EUR" });
    expect(readSeed(h.home, (p) => lines.push(p))).toEqual({ "usage.currency": "EUR" });
    h.write("import-seed.json", "[1");
    expect(readSeed(h.home, (p) => lines.push(p))).toEqual({});
    expect(lines).toEqual(["import-seed.json"]);
  });
});
