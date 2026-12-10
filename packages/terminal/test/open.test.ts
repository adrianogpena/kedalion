import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { launchers } from "../src/launchers";
import { openRoutes, openTerminal, openHolder, type OpenDeps, type OpenInput } from "../src/open";
import { readTerminalSettings, type TerminalSettings } from "../src/settings";
import { terminalHolder } from "../src/routes";
import { createTerminalSocket } from "../src/socket";
import { createSessions } from "../src/sessions";

type Created = Parameters<OpenDeps["sessions"]["create"]>[0];

function setup(over: { settings?: object; files?: string[]; dirs?: string[]; env?: Record<string, string>; resolveCwd?: OpenDeps["resolveCwd"]; ensure?: OpenDeps["ensureIntegration"]; approved?: boolean } = {}) {
  const created: Created[] = [];
  const warns: string[] = [];
  const files = new Set(over.files ?? ["/bin/bash", "/bin/zsh", "/opt/x/tool", "/bin/sh"]);
  const dirs = new Set(over.dirs ?? ["/w", "/p", "/home/u", "/d"]);
  const settings: TerminalSettings = readTerminalSettings({ terminal: over.settings ?? {} });
  const deps: OpenDeps = {
    sessions: {
      create: (o) => {
        created.push(o);
        return { id: `s${created.length}` } as never;
      },
    },
    settings: () => settings,
    lookup: () => ({
      platform: "linux",
      env: { SHELL: "/bin/zsh", PATH: "/bin", KEDALION_SECRET: "x", ...over.env },
      exists: (p) => files.has(p),
      isApproved: () => over.approved ?? true,
    }),
    launchers: () =>
      launchers({
        echo: {
          label: "Echo",
          parse: (a) => (a === "ok" ? "ok" : null),
          command: () => ["echo", "hi"],
          env: () => ({ ONLY: "1" }),
          meta: () => ({ m: 1 }),
        },
      }),
    resolveCwd: over.resolveCwd ?? (() => undefined),
    isDir: (p) => dirs.has(p),
    home: "/home/u",
    integrationDir: "/h/shell",
    ensureIntegration: over.ensure ?? (() => {}),
    warn: (m) => void warns.push(m),
  };
  const open = (b: Partial<OpenInput> = {}) => openTerminal(deps, { cols: 80, rows: 24, ...b });
  return { deps, created, warns, open };
}

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("did not throw");
};

describe("terminal.open", () => {
  test("default is auto: label shell, integration injected, no KEDALION_* in the env", async () => {
    const { open, created } = setup();
    expect(await open()).toBe("s1");
    const c = created[0]!;
    expect(c.label).toBe("shell");
    expect(c.shell).toBe("auto");
    expect(c.argv[0]).toBe("/bin/zsh");
    expect(c.env.ZDOTDIR).toBe(join("/h/shell", "zsh"));
    expect(c.env.PATH).toBe("/bin");
    expect(Object.keys(c.env).some((k) => k.startsWith("KEDALION_") && k !== "KEDALION_USER_ZDOTDIR")).toBe(false);
    expect(c.cwd).toBe("/home/u");
  });

  test("named profile: label is its name, env merged, integration off when profile says so", async () => {
    const profiles = [
      { id: "bash", name: "My bash", shell: "bash", env: { FOO: "1" }, shellIntegration: false },
    ];
    const { open, created } = setup({ settings: { profiles } });
    await open({ profile: "bash" });
    const c = created[0]!;
    expect(c.label).toBe("My bash");
    expect(c.profile).toBe("bash");
    expect(c.env.FOO).toBe("1");
    expect(c.argv).toEqual(["/bin/bash", "-l"]);
  });

  test("terminal.shellIntegration false and custom profiles skip integration", async () => {
    const a = setup({ settings: { shellIntegration: false } });
    await a.open({ profile: "bash" });
    expect(a.created[0]!.argv).toEqual(["/bin/bash", "-l"]);
    const profiles = [{ id: "mine", name: "Mine", shell: "custom", command: "/opt/x/tool", args: ["a"] }];
    const b = setup({ settings: { profiles } });
    await b.open({ profile: "mine" });
    expect(b.created[0]!.argv).toEqual(["/opt/x/tool", "a"]);
    expect(b.created[0]!.shell).toBe("custom");
  });

  test("integration folder failure skips integration with a warning", async () => {
    const { open, created, warns } = setup({
      ensure: () => {
        throw new Error("Shell integration folder is owned by another user: /h/shell");
      },
    });
    await open({ profile: "bash" });
    expect(created[0]!.argv).toEqual(["/bin/bash", "-l"]);
    expect(warns[0]).toContain("owned by another user");
  });

  test("default profile setting is used when available, else auto", async () => {
    const a = setup({ settings: { defaultProfile: "bash" } });
    await a.open();
    expect(a.created[0]!.label).toBe("bash");
    const b = setup({ settings: { defaultProfile: "fish" } });
    await b.open();
    expect(b.created[0]!.label).toBe("shell");
  });

  test("errors", async () => {
    const e1 = await errOf(setup().open({ profile: "nope" }));
    expect([e1.kind, e1.code, e1.message]).toEqual(["invalid", "terminalProfile", "Unknown terminal profile."]);

    const profiles = [{ id: "gone", name: "Gone", shell: "custom", command: "/missing/tool" }];
    const e2 = await errOf(setup({ settings: { profiles } }).open({ profile: "gone" }));
    expect([e2.code, e2.message]).toEqual(["terminalNoShell", "The profile shell is not on this machine."]);

    const e3 = await errOf(setup({ files: [] }).open());
    expect([e3.code, e3.message]).toEqual(["terminalNoShell", "No shell found on this machine."]);

    const e4 = await errOf(setup().open({ launcher: { kind: "nope", args: "ok" } }));
    expect([e4.code, e4.message]).toEqual(["terminalLauncher", "Unknown or invalid launcher."]);
    const e5 = await errOf(setup().open({ launcher: { kind: "echo", args: "bad" } }));
    expect(e5.code).toBe("terminalLauncher");

    const e6 = await errOf(setup().open({ root: "p1", path: "src" }));
    expect([e6.code, e6.message]).toEqual(["terminalNoResolver", "Working directories are not available."]);
  });

  test("an unapproved custom profile cannot be opened", async () => {
    const profiles = [{ id: "mine", name: "Mine", shell: "custom", command: "/opt/x/tool" }];
    const e = await errOf(setup({ settings: { profiles }, approved: false }).open({ profile: "mine" }));
    expect(e.code).toBe("terminalNoShell");
  });

  test("launcher: its env is the complete env, integration is off, label and meta come from it", async () => {
    const { open, created } = setup();
    await open({ launcher: { kind: "echo", args: "ok" } });
    const c = created[0]!;
    expect(c.argv).toEqual(["echo", "hi"]);
    expect(c.env).toEqual({ ONLY: "1" });
    expect(c.label).toBe("Echo");
    expect(c.meta).toEqual({ m: 1 });
    expect(c.launcher).toBe("echo");
    expect(c.shell).toBeUndefined();
  });

  test("cwd precedence: root+path > dir > profile cwd > terminal.cwd > home", async () => {
    const profiles = [{ id: "bash", name: "bash", shell: "bash", cwd: "/p" }];
    const settings = { profiles, cwd: "/d" };
    const all = setup({ settings, resolveCwd: () => async (root, path) => `/r/${root}/${path}` });
    await all.open({ profile: "bash", dir: "/w", root: "p1", path: "src" });
    expect(all.created[0]!.cwd).toBe("/r/p1/src");
    const s = setup({ settings });
    await s.open({ profile: "bash", dir: "/w" });
    await s.open({ profile: "bash" });
    await s.open({ profile: "bash", dir: "/not/a/dir" });
    await s.open({ dir: "/not/a/dir" });
    const t = setup({ settings: { cwd: "/d" } });
    await t.open();
    await t.open({ dir: "relative" });
    const h = setup({ settings: { cwd: "/nope" } });
    await h.open({ dir: "~" });
    await h.open();
    expect(s.created.map((c) => c.cwd)).toEqual(["/w", "/p", "/p", "/d"]);
    expect(t.created.map((c) => c.cwd)).toEqual(["/d", "/d"]);
    expect(h.created.map((c) => c.cwd)).toEqual(["/home/u", "/home/u"]);
  });
});

describe("terminal routes", () => {
  test("open returns a session and a ticket; shells, profiles and launchers list", async () => {
    const { deps } = setup();
    const sessions = createSessions({ spawn: () => ({ pid: 1, write() {}, resize() {}, kill() {}, onData: () => () => {}, onExit: () => () => {} }), scrollback: () => 100 });
    let n = 0;
    const tickets = { issue: () => `tk${++n}` };
    terminalHolder.set({ sessions, tickets });
    createTerminalSocket({ sessions, tickets });
    openHolder.set({ ...deps, sessions });
    const route = (id: string) => openRoutes.find((r) => r.def.id === id)!;
    const out = (await route("terminal.open").handler({ cols: 80, rows: 24 }, {} as never)) as { session: string; ticket: string };
    expect(out.ticket).toBe("tk1");
    expect(sessions.info(out.session).label).toBe("shell");
    expect(await route("terminal.shells").handler({}, {} as never)).toEqual(["auto", "bash", "zsh", "sh"]);
    const profiles = (await route("terminal.profiles").handler({}, {} as never)) as { id: string }[];
    expect(profiles.map((p) => p.id)).toEqual(["bash", "zsh", "sh"]);
    expect(await route("terminal.launchers").handler({}, {} as never)).toEqual([{ id: "echo", label: "Echo" }]);
    sessions.closeAll();
  });

  test("input shape is validated by the route definition", () => {
    const def = openRoutes.find((r) => r.def.id === "terminal.open")!.def;
    const schema = def.input as { safeParse(v: unknown): { success: boolean } };
    expect(schema.safeParse({ cols: 0, rows: 24 }).success).toBe(false);
    expect(schema.safeParse({ cols: 1001, rows: 24 }).success).toBe(false);
    expect(schema.safeParse({ cols: 80, rows: 24, extra: 1 }).success).toBe(false);
    expect(schema.safeParse({ cols: 80, rows: 24, launcher: { kind: "claude", args: { a: 1 } } }).success).toBe(true);
  });
});
