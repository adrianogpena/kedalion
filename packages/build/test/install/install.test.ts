import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInstall, type InstallOptions } from "../../src/install/install";
import { readManifest, writeManifest } from "../../src/install/manifest";
import { AUMID_KEY, RUN_KEY, RUN_VALUE, type InstallPorts } from "../../src/install/ports";
import { runUninstall } from "../../src/install/uninstall";

function fakePorts() {
  const values = new Map<string, string>();
  const keys = new Set<string>();
  let protocol: string | null = null;
  const id = (key: string, name: string | null) => `${key}\u0000${name ?? ""}`;
  const shortcuts: string[] = [];
  const ports: InstallPorts = {
    registry: {
      getValue: async (key, name) => values.get(id(key, name)) ?? null,
      setValue: async (key, name, data) => {
        keys.add(key);
        values.set(id(key, name), data);
      },
      deleteValue: async (key, name) => void values.delete(id(key, name)),
      keyExists: async (key) => keys.has(key),
      deleteKey: async (key) => {
        keys.delete(key);
        for (const k of [...values.keys()]) if (k.startsWith(`${key}\u0000`)) values.delete(k);
      },
    },
    protocol: {
      registered: async () => protocol,
      register: async (command) => void (protocol = command),
      unregister: async () => void (protocol = null),
    },
    writeShortcut: (spec) => {
      shortcuts.push(spec.path);
      writeFileSync(spec.path, `lnk:${spec.target} ${spec.args ?? ""}`);
    },
  };
  return { ports, values, keys, shortcuts, protocol: () => protocol, setProtocol: (c: string | null) => void (protocol = c), id };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kedalion-install-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function options(fake: ReturnType<typeof fakePorts>, extra: Partial<InstallOptions> = {}): InstallOptions & { lines: string[] } {
  const lines: string[] = [];
  const home = join(dir, "home");
  return {
    platform: "win32",
    home,
    defaultHome: home,
    register: false,
    root: join(dir, "repo"),
    bun: "C:\\bun\\bun.exe",
    conhost: "C:\\Windows\\System32\\conhost.exe",
    startMenuDir: join(dir, "start"),
    desktopDir: join(dir, "desktop"),
    ports: fake.ports,
    log: (l) => lines.push(l),
    lines,
    ...extra,
  };
}

function seedOld(fake: ReturnType<typeof fakePorts>, o: InstallOptions) {
  mkdirSync(o.startMenuDir, { recursive: true });
  writeFileSync(join(o.startMenuDir, "Kedalion.lnk"), "old-start");
  fake.values.set(fake.id(RUN_KEY, RUN_VALUE), "C:\\Old\\kedalion.exe");
  fake.setProtocol('"C:\\Old\\kedalion.exe" "%1"');
  fake.keys.add(AUMID_KEY);
  fake.values.set(fake.id(AUMID_KEY, "DisplayName"), "Old Name");
  fake.values.set(fake.id(AUMID_KEY, "IconUri"), "C:\\Old\\icon.png");
}

describe("install-app", () => {
  test("not Windows: says so and exits 1", async () => {
    const fake = fakePorts();
    const o = options(fake, { platform: "linux" });
    expect(await runInstall(o)).toBe(1);
    expect(o.lines.join("\n")).toContain("not supported on this platform yet");
    expect(existsSync(o.home)).toBe(false);
  });

  test("a non-default home is refused without --register", async () => {
    const fake = fakePorts();
    const o = options(fake, { home: join(dir, "other") });
    expect(await runInstall(o)).toBe(1);
    expect(fake.shortcuts).toEqual([]);
    expect(await runInstall({ ...o, register: true })).toBe(0);
  });

  test("writes the registrations and records the previous values first", async () => {
    const fake = fakePorts();
    const o = options(fake);
    seedOld(fake, o);
    expect(await runInstall(o)).toBe(0);

    const manifest = readManifest(o.home)!;
    expect(manifest.run.value).toBe("C:\\Old\\kedalion.exe");
    expect(manifest.protocol.command).toBe('"C:\\Old\\kedalion.exe" "%1"');
    expect(manifest.aumid).toEqual({ existed: true, displayName: "Old Name", iconUri: "C:\\Old\\icon.png" });
    expect(manifest.oldShortcuts).toHaveLength(1);
    expect(readFileSync(manifest.oldShortcuts[0]!.backup, "utf8")).toBe("old-start");

    expect(fake.values.has(fake.id(RUN_KEY, RUN_VALUE))).toBe(false);
    expect(fake.protocol()).toBe(
      `"C:\\Windows\\System32\\conhost.exe" --headless "C:\\bun\\bun.exe" "${join(o.root, "packages", "build", "src", "start.ts")}" --open-url "%1"`,
    );
    expect(fake.values.get(fake.id(AUMID_KEY, "DisplayName"))).toBe("Kedalion");
    expect(fake.shortcuts).toEqual([join(o.startMenuDir, "Kedalion.lnk"), join(o.desktopDir, "Kedalion.lnk")]);
    expect(readFileSync(join(o.startMenuDir, "Kedalion.lnk"), "utf8")).toContain("--headless");
  });

  test("a second install keeps the first manifest's previous values", async () => {
    const fake = fakePorts();
    const o = options(fake);
    seedOld(fake, o);
    await runInstall(o);
    const first = readManifest(o.home)!;
    await runInstall(o);
    const second = readManifest(o.home)!;
    expect(second.protocol).toEqual(first.protocol);
    expect(second.run).toEqual(first.run);
    expect(second.aumid).toEqual(first.aumid);
    expect(second.oldShortcuts).toEqual(first.oldShortcuts);
    expect(second.createdAt).toBe(first.createdAt);
  });

  test("uninstall puts every previous value back", async () => {
    const fake = fakePorts();
    const o = options(fake);
    seedOld(fake, o);
    await runInstall(o);
    expect(await runUninstall({ platform: "win32", home: o.home, defaultHome: o.home, register: false, ports: fake.ports })).toBe(0);

    expect(fake.values.get(fake.id(RUN_KEY, RUN_VALUE))).toBe("C:\\Old\\kedalion.exe");
    expect(fake.protocol()).toBe('"C:\\Old\\kedalion.exe" "%1"');
    expect(fake.values.get(fake.id(AUMID_KEY, "DisplayName"))).toBe("Old Name");
    expect(fake.values.get(fake.id(AUMID_KEY, "IconUri"))).toBe("C:\\Old\\icon.png");
    expect(readFileSync(join(o.startMenuDir, "Kedalion.lnk"), "utf8")).toBe("old-start");
    expect(existsSync(join(o.desktopDir, "Kedalion.lnk"))).toBe(false);
    expect(readManifest(o.home)).toBeNull();
  });

  test("uninstall on a clean machine removes what install added", async () => {
    const fake = fakePorts();
    const o = options(fake);
    await runInstall(o);
    await runUninstall({ platform: "win32", home: o.home, defaultHome: o.home, register: false, ports: fake.ports });
    expect(fake.protocol()).toBeNull();
    expect(fake.keys.has(AUMID_KEY)).toBe(false);
    expect(fake.values.size).toBe(0);
    expect(existsSync(join(o.startMenuDir, "Kedalion.lnk"))).toBe(false);
  });

  test("uninstall restores the statusLine entries of the manifest", async () => {
    const fake = fakePorts();
    const o = options(fake);
    await runInstall(o);
    const settings = join(dir, "claude-settings.json");
    const foreign = join(dir, "claude-other.json");
    writeFileSync(settings, JSON.stringify({ theme: "x", statusLine: { type: "command", command: "ours" } }));
    writeFileSync(foreign, JSON.stringify({ statusLine: { type: "command", command: "changed since" } }));
    const manifest = readManifest(o.home)!;
    manifest.statusLine = [
      { file: settings, previous: { type: "command", command: "theirs" }, command: "ours" },
      { file: foreign, previous: null, command: "ours" },
    ];
    writeManifest(o.home, manifest);

    await runUninstall({ platform: "win32", home: o.home, defaultHome: o.home, register: false, ports: fake.ports, log: (l) => o.lines.push(l) });
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ theme: "x", statusLine: { type: "command", command: "theirs" } });
    expect(JSON.parse(readFileSync(foreign, "utf8")).statusLine.command).toBe("changed since");
    expect(o.lines.join("\n")).toContain("was not restored");
  });

  test("uninstall restores the statusLine the app installed from statusline/state.json", async () => {
    const fake = fakePorts();
    const o = options(fake);
    await runInstall(o);
    const accounts = join(dir, "accounts");
    mkdirSync(join(accounts, ".claude"), { recursive: true });
    mkdirSync(join(accounts, ".other"), { recursive: true });
    const mine = join(accounts, ".claude", "settings.json");
    const changed = join(accounts, ".other", "settings.json");
    writeFileSync(mine, JSON.stringify({ theme: "x", statusLine: { type: "command", command: "wrapper .claude" } }));
    writeFileSync(changed, JSON.stringify({ statusLine: { type: "command", command: "someone else" } }));
    mkdirSync(join(o.home, "statusline"), { recursive: true });
    const stateFile = join(o.home, "statusline", "state.json");
    writeFileSync(
      stateFile,
      JSON.stringify({
        ".claude": { previous: { type: "command", command: "theirs" }, command: "wrapper .claude" },
        ".other": { previous: null, command: "wrapper .other" },
      }),
    );

    await runUninstall({ platform: "win32", home: o.home, defaultHome: o.home, register: false, ports: fake.ports, accountsRoot: accounts, log: (l) => o.lines.push(l) });
    expect(JSON.parse(readFileSync(mine, "utf8"))).toEqual({ theme: "x", statusLine: { type: "command", command: "theirs" } });
    expect(JSON.parse(readFileSync(changed, "utf8")).statusLine.command).toBe("someone else");
    expect(Object.keys(JSON.parse(readFileSync(stateFile, "utf8")))).toEqual([".other"]);
    expect(o.lines.join("\n")).toContain(".other");
  });

  test.each(["win32", "linux", "darwin"] as const)("uninstall restores the statusLine without an install manifest on %s", async (platform) => {
    const fake = fakePorts();
    const home = join(dir, "home");
    const settings = join(dir, ".claude", "settings.json");
    mkdirSync(join(dir, ".claude"));
    mkdirSync(join(home, "statusline"), { recursive: true });
    writeFileSync(settings, `\uFEFF${JSON.stringify({ theme: "x", statusLine: { type: "command", command: "wrapper" } })}`);
    writeFileSync(join(home, "statusline", "state.json"), JSON.stringify({ ".claude": { previous: { type: "command", command: "theirs" }, command: "wrapper" } }));
    const run = () => runUninstall({ platform, home, defaultHome: home, register: false, ports: fake.ports, accountsRoot: dir });
    expect(await run()).toBe(0);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ theme: "x", statusLine: { type: "command", command: "theirs" } });
    expect(await run()).toBe(1);
  });

  test("uninstall removes the DefaultIcon it set and keeps a foreign one", async () => {
    const fake = fakePorts();
    const o = options(fake);
    seedOld(fake, o);
    await runInstall(o);
    const { PROTOCOL_ICON_KEY } = await import("../../src/install/ports");
    fake.keys.add(PROTOCOL_ICON_KEY);
    fake.values.set(fake.id(PROTOCOL_ICON_KEY, null), `"C:\\repo\\packages\\build\\assets\\kedalion.ico",0`);
    await runUninstall({ platform: "win32", home: o.home, defaultHome: o.home, register: false, ports: fake.ports, accountsRoot: join(dir, "none") });
    expect(fake.keys.has(PROTOCOL_ICON_KEY)).toBe(false);

    const again = fakePorts();
    const o2 = options(again);
    seedOld(again, o2);
    await runInstall(o2);
    again.keys.add(PROTOCOL_ICON_KEY);
    again.values.set(again.id(PROTOCOL_ICON_KEY, null), `"C:\\Old\\old.ico",0`);
    await runUninstall({ platform: "win32", home: o2.home, defaultHome: o2.home, register: false, ports: again.ports, accountsRoot: join(dir, "none") });
    expect(again.keys.has(PROTOCOL_ICON_KEY)).toBe(true);
  });

  test("uninstall without a manifest exits 1", async () => {
    const fake = fakePorts();
    const lines: string[] = [];
    const home = join(dir, "home");
    const code = await runUninstall({ platform: "win32", home, defaultHome: home, register: false, ports: fake.ports, log: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines[0]).toContain("Nothing to uninstall");
  });

  test("uninstall off Windows exits 1", async () => {
    const fake = fakePorts();
    const home = join(dir, "home");
    expect(await runUninstall({ platform: "darwin", home, defaultHome: home, register: false, ports: fake.ports })).toBe(1);
  });
});
