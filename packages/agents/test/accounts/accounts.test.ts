import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { accountNodeLabel, createAccountAdmin, createAccountPrefsStore, createAccountRegistry, normalizeName, ownerName, resolveActiveAccount } from "../../src/ext/g8";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "acc-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const login = (dir: string, email: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
};

describe("registry", () => {
  test("default first even logged out, others need email, sorted", () => {
    mkdirSync(join(home, ".claude"));
    login(join(home, ".claude-b"), "b@x.com");
    login(join(home, ".claude-a"), " a@x.com ");
    mkdirSync(join(home, ".claude-none"));
    const list = createAccountRegistry(home).list();
    expect(list.map((a) => a.id)).toEqual([".claude", ".claude-a", ".claude-b"]);
    expect(list[0]).toMatchObject({ isDefault: true, email: null, label: ".claude", pending: false });
    expect(list[1]!.email).toBe("a@x.com");
  });
  test("no config dir at all lists only the default", () => {
    const list = createAccountRegistry(join(home, "missing")).list();
    expect(list).toHaveLength(1);
    expect(list[0]!.isDefault).toBe(true);
    expect(list[0]!.missing).toBe(true);
  });
  test("default email falls back to ~/.claude.json", () => {
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "d@x.com" } }));
    expect(createAccountRegistry(home).list()[0]!.email).toBe("d@x.com");
  });
  test("pending lifecycle is per registry", () => {
    const dir = join(home, ".claude-p");
    mkdirSync(dir);
    const r = createAccountRegistry(home);
    expect(r.list()).toHaveLength(1);
    r.markPending(dir);
    expect(r.list()[1]).toMatchObject({ id: ".claude-p", pending: true, label: ".claude-p", email: null });
    expect(createAccountRegistry(home).list()).toHaveLength(1);
    r.forgetPending(dir);
    expect(r.list()).toHaveLength(1);
  });
  test("keeps the last known email when the file becomes unreadable", () => {
    const dir = join(home, ".claude-k");
    login(dir, "k@x.com");
    const r = createAccountRegistry(home);
    r.list();
    writeFileSync(join(dir, ".claude.json"), "{broken");
    expect(r.list()[1]!.email).toBe("k@x.com");
  });
  test("active resolution and labels", () => {
    login(join(home, ".claude-a"), "al@x.com");
    const list = createAccountRegistry(home).list();
    expect(resolveActiveAccount(list, "")!.id).toBe(".claude");
    expect(resolveActiveAccount(list, join(home, ".CLAUDE-A").replace(/\\/g, "/") + "/")!.id).toBe(".claude-a");
    expect(resolveActiveAccount(list, "/nope")!.id).toBe(".claude");
    expect(resolveActiveAccount([list[1]!], "/nope")!.id).toBe(".claude-a");
    expect(resolveActiveAccount([], "")).toBeUndefined();
    expect(ownerName(list[1]!)).toBe("al");
    expect(ownerName(list[0]!)).toBe(".claude");
    expect(accountNodeLabel(list[0]!)).toBe("default");
    expect(accountNodeLabel(list[1]!)).toBe("al@x.com");
    expect(accountNodeLabel({ ...list[1]!, email: null })).toBe(".claude-a");
  });
});

describe("admin", () => {
  const make = (over: Partial<Parameters<typeof createAccountAdmin>[0]> = {}) => {
    const registry = createAccountRegistry(home);
    const deleted: string[][] = [];
    const admin = createAccountAdmin({ home, registry, liveSessionOf: () => false, activeDir: () => "", onDeleted: (id, dir) => deleted.push([id, dir]), ...over });
    return { admin, registry, deleted };
  };

  test("name normalisation", () => {
    expect(normalizeName("work")).toBe(".claude-work");
    expect(normalizeName("claude-work")).toBe(".claude-work");
    expect(normalizeName(".claude-work")).toBe(".claude-work");
    expect(normalizeName("a..b")).toBeUndefined();
    expect(normalizeName("a/b")).toBeUndefined();
    expect(normalizeName("...")).toBeUndefined();
    const { admin } = make();
    expect(admin.add("a b", [])).toEqual({ ok: false, error: "invalidName" });
  });

  test("add creates pending account, junction and file link counts", () => {
    const def = join(home, ".claude");
    mkdirSync(join(def, "skills"), { recursive: true });
    writeFileSync(join(def, "CLAUDE.md"), "x");
    const calls: string[] = [];
    const { admin, registry } = make({
      symlink: (t, p, type) => {
        calls.push(type);
        if (type === "file") throw new Error("EPERM");
        symlinkSync(t, p, "junction");
      },
    });
    const r = admin.add("work", ["skills", "CLAUDE.md", "agents", "bogus"]);
    expect(r).toEqual({ ok: true, id: ".claude-work", linked: 1, unlinked: 0, skipped: 1, skippedDevMode: 1 });
    expect(calls).toEqual(["junction", "file"]);
    expect(lstatSync(join(home, ".claude-work", "skills")).isSymbolicLink()).toBe(true);
    expect(registry.list()[1]).toMatchObject({ id: ".claude-work", pending: true });
  });

  test("add: existing listed folder is exists, folder without login is taken back", () => {
    const { admin, registry } = make();
    login(join(home, ".claude-has"), "h@x.com");
    expect(admin.add("has", [])).toEqual({ ok: false, error: "exists" });
    mkdirSync(join(home, ".claude-old"));
    expect(registry.list()).toHaveLength(2);
    expect(admin.add("old", [])).toMatchObject({ ok: true, id: ".claude-old" });
    expect(admin.add("old", [])).toEqual({ ok: false, error: "exists" });
  });

  test("edit: read, apply, real entries untouched, default refused", () => {
    const def = join(home, ".claude");
    mkdirSync(join(def, "skills"), { recursive: true });
    mkdirSync(join(def, "agents"), { recursive: true });
    const { admin } = make();
    admin.add("w", ["skills"]);
    mkdirSync(join(home, ".claude-w", "agents"));
    expect(admin.edit(".claude-w")).toEqual({ ok: true, shared: ["skills"] });
    const r = admin.edit(".claude-w", ["agents"]);
    expect(r).toEqual({ ok: true, linked: 0, unlinked: 1, skipped: 1, skippedDevMode: 0 });
    expect(existsSync(join(def, "skills"))).toBe(true);
    expect(admin.edit(".claude")).toEqual({ ok: false, error: "default" });
    expect(admin.edit(".claude-zz")).toEqual({ ok: false, error: "notFound" });
    expect(admin.edit("../x")).toEqual({ ok: false, error: "invalidName" });
  });

  test("remove: busy while live, never follows links, onDeleted and wasActive", () => {
    const def = join(home, ".claude");
    mkdirSync(join(def, "skills"), { recursive: true });
    writeFileSync(join(def, "skills", "keep.txt"), "k");
    let live = true;
    const { admin, deleted } = make({ liveSessionOf: () => live, activeDir: () => join(home, ".claude-w") });
    admin.add("w", ["skills"]);
    expect(admin.remove(".claude-w")).toEqual({ ok: false, error: "busy" });
    expect(deleted).toEqual([]);
    live = false;
    expect(admin.remove(".claude-w")).toEqual({ ok: true, wasActive: true });
    expect(deleted).toEqual([[".claude-w", join(home, ".claude-w")]]);
    expect(existsSync(join(home, ".claude-w"))).toBe(false);
    expect(existsSync(join(def, "skills", "keep.txt"))).toBe(true);
    expect(admin.remove(".claude-w")).toEqual({ ok: false, error: "notFound" });
    expect(admin.remove(".claude")).toEqual({ ok: false, error: "default" });
  });
});

describe("prefs", () => {
  const make = (ids = [".claude", ".claude-a"]) => {
    const db = openDb(":memory:");
    for (const m of agentsMigrations) m.up(db);
    return createAccountPrefsStore(db, () => ids);
  };
  test("put replaces the whole map, drops empty entries", () => {
    const s = make();
    expect(s.put({ ".claude": { planKind: "budget" }, ".claude-a": {} })).toEqual({ ok: true, prefs: { ".claude": { planKind: "budget" } } });
    expect(s.put({ ".claude-a": { planKind: "both" } })).toEqual({ ok: true, prefs: { ".claude-a": { planKind: "both" } } });
    expect(s.get()).toEqual({ ".claude-a": { planKind: "both" } });
    s.drop(".claude-a");
    expect(s.get()).toEqual({});
  });
  test("strict invalid leaves the store unchanged", () => {
    const s = make();
    s.put({ ".claude": { planKind: "budget" } });
    for (const bad of [null, [], "x", { nope: { planKind: "budget" } }, { ".claude": { planKind: "x" } }, { ".claude": { other: 1 } }, { ".claude": "a" }, { ".claude": { planKind: 3 } }]) {
      expect(s.put(bad)).toEqual({ ok: false, error: "invalid" });
    }
    expect(s.get()).toEqual({ ".claude": { planKind: "budget" } });
  });
});
