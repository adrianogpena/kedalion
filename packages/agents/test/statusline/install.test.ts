import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStatuslineInstaller } from "../../src/ext/g10";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(settings?: string, extra: Partial<Parameters<typeof createStatuslineInstaller>[0]> = {}) {
  root = mkdtempSync(join(tmpdir(), "sl-install-"));
  const dir = join(root, ".claude-work");
  mkdirSync(dir);
  const file = join(dir, "settings.json");
  if (settings !== undefined) writeFileSync(file, settings);
  const home = join(root, "kedalion");
  let n = 0;
  const installer = createStatuslineInstaller({
    home,
    accountDir: (a) => (a === ".claude-work" ? dir : undefined),
    execPath: "/bin/bun",
    register: true,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, n++)),
    ...extra,
  });
  return { dir, file, home, installer };
}

const backups = (file: string) => readdirSync(join(file, "..")).filter((f) => f.startsWith("settings.json.kedalion-") && f.endsWith(".bak"));
const A = ".claude-work";

test("install keeps keys and formatting, backs up, chains the previous statusLine", async () => {
  const original = '{\r\n    "theme": "dark",\r\n    "statusLine": { "type": "command", "command": "my-line", "padding": 2, "refreshInterval": 5 },\r\n    "env": { "A": "1" }\r\n}\r\n';
  const { file, home, installer } = setup(original);
  expect(await installer.install(A)).toEqual({ ok: true });
  const written = readFileSync(file, "utf8");
  expect(written).toContain('\r\n    "theme": "dark"');
  expect(written.endsWith("}\r\n")).toBe(true);
  const json = JSON.parse(written);
  expect(Object.keys(json)).toEqual(["theme", "statusLine", "env"]);
  expect(json.statusLine).toMatchObject({ type: "command", padding: 2, refreshInterval: 5 });
  expect(json.statusLine.command).toContain("statusline.");
  expect(json.statusLine.command).toMatch(/ "?\.claude-work"?$/);
  expect(json.statusLine.command).not.toContain("\\");
  expect(backups(file)).toEqual(["settings.json.kedalion-2026-01-01T00-00-00-000Z.bak"]);
  expect(readFileSync(join(file, "..", backups(file)[0]!), "utf8")).toBe(original);
  const state = JSON.parse(readFileSync(join(home, "statusline", "state.json"), "utf8"));
  expect(state[A].previous).toEqual({ type: "command", command: "my-line", padding: 2, refreshInterval: 5 });
  expect(existsSync(join(home, "statusline", "statusline.mjs"))).toBe(true);
  expect(await installer.status(A)).toEqual({ installed: true, previous: "my-line" });
});

test("uninstall restores the previous statusLine and forgets the state", async () => {
  const original = '{\n  "statusLine": { "type": "command", "command": "my-line" },\n  "x": 1\n}\n';
  const { file, installer } = setup(original);
  await installer.install(A);
  expect(await installer.uninstall(A)).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ statusLine: { type: "command", command: "my-line" }, x: 1 });
  expect(backups(file)).toHaveLength(2);
  expect(await installer.status(A)).toEqual({ installed: false, previous: null });
});

test("no previous statusLine: uninstall removes the key; a missing settings.json is created without a backup", async () => {
  const { file, installer } = setup();
  expect((await installer.install(A)).ok).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).statusLine.type).toBe("command");
  expect(backups(file)).toHaveLength(0);
  await installer.uninstall(A);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
});

test("install twice is a no-op; uninstall leaves a statusLine the user changed since", async () => {
  const { file, installer } = setup('{"statusLine":{"type":"command","command":"keep"}}');
  await installer.install(A);
  await installer.install(A);
  expect(await installer.status(A)).toEqual({ installed: true, previous: "keep" });
  expect(backups(file)).toHaveLength(1);
  writeFileSync(file, '{"statusLine":{"type":"command","command":"newer"}}');
  expect((await installer.uninstall(A)).ok).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).statusLine.command).toBe("newer");
  expect(backups(file)).toHaveLength(1);
});

test("BOM is preserved and stripped for parsing", async () => {
  const { file, installer } = setup('﻿{"a":1}\n');
  expect((await installer.install(A)).ok).toBe(true);
  const text = readFileSync(file, "utf8");
  expect(text.startsWith("﻿")).toBe(true);
  expect(JSON.parse(text.slice(1)).a).toBe(1);
});

test("an unparsable or non-object settings.json is refused and left untouched", async () => {
  const bad = setup("{ nope");
  expect(await bad.installer.install(A)).toEqual({ ok: false, error: "invalidSettings" });
  expect(readFileSync(bad.file, "utf8")).toBe("{ nope");
  expect(backups(bad.file)).toHaveLength(0);
  rmSync(root, { recursive: true, force: true });
  const arr = setup("[1]");
  expect(await arr.installer.install(A)).toEqual({ ok: false, error: "invalidSettings" });
});

test("a symlinked settings.json is refused", async () => {
  const { dir, file, installer } = setup();
  const target = join(root, "shared.json");
  writeFileSync(target, "{}");
  try {
    symlinkSync(target, file);
  } catch {
    return;
  }
  expect(await installer.install(A)).toEqual({ ok: false, error: "sharedSettings" });
  expect(readFileSync(target, "utf8")).toBe("{}");
  expect(existsSync(dir)).toBe(true);
});

test("unknown account and unsafe id", async () => {
  const { installer } = setup("{}");
  expect(await installer.install("nope")).toEqual({ ok: false, error: "unknownAccount" });
  expect(await installer.install("a b;rm")).toEqual({ ok: false, error: "unknownAccount" });
});

test("a non-default home without register is refused", async () => {
  const { installer } = setup("{}", { register: false, defaultHome: join(tmpdir(), "somewhere-else") });
  expect(await installer.install(A)).toEqual({ ok: false, error: "notRegistered" });
});

test("a failed settings write rolls the state back", async () => {
  const { file, home, installer } = setup("{}");
  rmSync(file);
  mkdirSync(file);
  const res = await installer.install(A);
  expect(res.ok).toBe(false);
  expect(existsSync(join(home, "statusline", "state.json"))).toBe(false);
});

test("an unreadable state.json refuses writes and keeps the file aside", async () => {
  const { file, home, installer } = setup("{}");
  mkdirSync(join(home, "statusline"), { recursive: true });
  writeFileSync(join(home, "statusline", "state.json"), "{ broken");
  expect(await installer.install(A)).toEqual({ ok: false, error: "writeFailed" });
  expect(readFileSync(file, "utf8")).toBe("{}");
  expect(readdirSync(join(home, "statusline")).some((f) => f.startsWith("state.json.corrupt-"))).toBe(true);
});

test("fixUp re-points the command when the launcher path changed and forget drops the entry", async () => {
  const { file, home, installer } = setup('{"statusLine":{"type":"command","command":"orig"}}');
  await installer.install(A);
  const moved = createStatuslineInstaller({
    home,
    accountDir: () => join(file, ".."),
    execPath: "/other/bun",
    register: true,
    platform: process.platform === "win32" ? "linux" : "win32",
  });
  await moved.fixUp();
  const cmd = JSON.parse(readFileSync(file, "utf8")).statusLine.command as string;
  expect(cmd).toContain(process.platform === "win32" ? "statusline.sh" : "statusline.cmd");
  expect(await moved.status(A)).toEqual({ installed: true, previous: "orig" });
  expect(backups(file)).toHaveLength(2);
  await moved.forget(A);
  expect(await moved.status(A)).toEqual({ installed: false, previous: null });
});

test("the windows command is unquoted, with ~ for a home folder that has spaces, and another home still unwraps it", async () => {
  const { file } = setup('{"statusLine":{"type":"command","command":"mine"}}');
  const userHome = join(root, "Zoe K");
  const make = (home: string) => createStatuslineInstaller({ home, accountDir: () => join(file, ".."), execPath: "C:/bun.exe", register: true, platform: "win32", userHome });
  const command = () => JSON.parse(readFileSync(file, "utf8")).statusLine.command as string;
  await make(join(userHome, ".kedalion")).install(A);
  expect(command()).toBe(`~/.kedalion/statusline/statusline.cmd ${A}`);
  const other = make(join(root, "other home"));
  await other.install(A);
  expect(command()).toStartWith('"');
  expect((await other.status(A)).previous).toBe("mine");
});

test("two Kedalion homes installed in turn keep the user's own statusLine and never chain each other", async () => {
  const { file, home, installer } = setup('{"statusLine":{"type":"command","command":"mine"}}');
  const other = createStatuslineInstaller({ home: join(root, "other"), accountDir: () => join(file, ".."), execPath: "/bin/bun", register: true });
  await installer.install(A);
  await other.install(A);
  expect(await other.status(A)).toEqual({ installed: true, previous: "mine" });
  await installer.install(A);
  expect(await installer.status(A)).toEqual({ installed: true, previous: "mine" });
  expect(readdirSync(join(file, "..")).filter((f) => f.endsWith(".kd-tmp"))).toEqual([]);
  expect(existsSync(join(home, "statusline", "state.json"))).toBe(true);
});

const MINE = '{"statusLine":{"type":"command","command":"mine","padding":2},"x":1}';
const mine = { type: "command", command: "mine", padding: 2 };

test.each([
  ["the state entry is gone", (home: string) => writeFileSync(join(home, "statusline", "state.json"), "{}")],
  ["the data folder is gone", (home: string) => rmSync(home, { recursive: true })],
])("when %s, uninstall and install both find the previous statusLine in the backup", async (_name, lose) => {
  const { file, home, installer } = setup(MINE);
  await installer.install(A);
  lose(home);
  expect(await installer.uninstall(A)).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ statusLine: mine, x: 1 });

  await installer.install(A);
  lose(home);
  expect(await installer.install(A)).toEqual({ ok: true });
  expect(await installer.status(A)).toEqual({ installed: true, previous: "mine" });
  await installer.uninstall(A);
  expect(JSON.parse(readFileSync(file, "utf8")).statusLine).toEqual(mine);
});

test("a lost entry of an account that had no statusLine restores none, also when an older backup has one", async () => {
  const { file, home, installer } = setup(MINE);
  await installer.install(A);
  await installer.uninstall(A);
  writeFileSync(file, '{"x":1}');
  await installer.install(A);
  rmSync(home, { recursive: true });
  expect(await installer.uninstall(A)).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ x: 1 });
});

test("uninstall without an entry leaves a statusLine that is not ours", async () => {
  const { file, installer } = setup(MINE);
  expect(await installer.uninstall(A)).toEqual({ ok: true });
  expect(readFileSync(file, "utf8")).toBe(MINE);
});

test("installing over another Kedalion home that was deleted recovers the previous statusLine", async () => {
  const { file, home, installer } = setup(MINE);
  await installer.install(A);
  rmSync(home, { recursive: true });
  const other = createStatuslineInstaller({ home: join(root, "other"), accountDir: () => join(file, ".."), execPath: "/bin/bun", register: true });
  await other.install(A);
  expect(await other.status(A)).toEqual({ installed: true, previous: "mine" });
});

test("uninstall keeps the state entry when the settings cannot be written", async () => {
  const { file, home, installer } = setup(MINE);
  await installer.install(A);
  const state = readFileSync(join(home, "statusline", "state.json"), "utf8");
  mkdirSync(`${file}.${process.pid}.kd-tmp`);
  expect((await installer.uninstall(A)).ok).toBe(false);
  expect(readFileSync(join(home, "statusline", "state.json"), "utf8")).toBe(state);
});
