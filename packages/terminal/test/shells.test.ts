import { describe, expect, test } from "bun:test";
import { approvalKey } from "@kedalion/core/approvals";
import { mergeProfiles, profileArgv } from "../src/profiles";
import { availableShells, resolveShell, type ShellLookup } from "../src/shells";
import { plainShellEnv } from "../src/env";

const lookup = (over: Partial<ShellLookup> & { files?: string[] }): ShellLookup => {
  const files = new Set(over.files ?? []);
  return { platform: "linux", env: {}, exists: (p) => files.has(p), ...over };
};

describe("resolveShell", () => {
  test("windows defaults and fallbacks", () => {
    const l = lookup({
      platform: "win32",
      env: { SystemRoot: "D:\\Win" },
      files: [
        "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "D:\\Win\\System32\\cmd.exe",
      ],
    });
    expect(resolveShell("auto", l)).toEqual(["D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoLogo"]);
    expect(resolveShell("git-bash", l)).toEqual(["C:\\Program Files\\Git\\bin\\bash.exe", "--login", "-i"]);
    expect(resolveShell("cmd", l)).toEqual(["D:\\Win\\System32\\cmd.exe"]);
    expect(resolveShell("pwsh", l)).toBeNull();
    expect(resolveShell("bash", l)).toBeNull();
    expect(availableShells(l)).toEqual(["auto", "powershell", "cmd", "git-bash"]);
  });

  test("posix auto prefers an absolute existing $SHELL, then bash, then sh", () => {
    expect(resolveShell("auto", lookup({ env: { SHELL: "/usr/bin/zsh" }, files: ["/usr/bin/zsh"] }))).toEqual([
      "/usr/bin/zsh",
      "-l",
      "-o",
      "nopromptsp",
    ]);
    expect(resolveShell("auto", lookup({ env: { SHELL: "/gone/zsh" }, files: ["/usr/bin/bash", "/bin/sh"] }))).toEqual([
      "/usr/bin/bash",
      "-l",
    ]);
    expect(resolveShell("auto", lookup({ files: ["/bin/sh"] }))).toEqual(["/bin/sh", "-l"]);
    expect(resolveShell("auto", lookup({}))).toBeNull();
    expect(resolveShell("powershell", lookup({ files: ["/bin/sh"] }))).toBeNull();
  });

  test("shellPaths wins only when it exists and is approved", () => {
    const path = "/opt/custom/fish";
    const files = [path, "/usr/bin/fish"];
    const base = { files, shellPaths: { fish: path } };
    expect(resolveShell("fish", lookup(base))).toEqual(["/usr/bin/fish", "-l"]);
    expect(resolveShell("fish", lookup({ ...base, isApproved: () => false }))).toEqual(["/usr/bin/fish", "-l"]);
    const ok = lookup({ ...base, isApproved: (k) => k === approvalKey.shellPath("fish", path) });
    expect(resolveShell("fish", ok)).toEqual([path, "-l"]);
    const missing = lookup({ files: ["/usr/bin/fish"], shellPaths: { fish: path }, isApproved: () => true });
    expect(resolveShell("fish", missing)).toEqual(["/usr/bin/fish", "-l"]);
  });

  test("an approved shellPaths entry makes bash available on windows", () => {
    const path = "C:\\tools\\bash.exe";
    const l = lookup({ platform: "win32", files: [path], shellPaths: { bash: path }, isApproved: () => true });
    expect(resolveShell("bash", l)).toEqual([path, "-l"]);
  });
});

describe("profiles", () => {
  const base = lookup({ files: ["/bin/bash", "/bin/zsh", "/opt/x/tool"] });

  test("one built-in per available shell, then custom profiles", () => {
    const list = mergeProfiles([{ id: "mine", name: "Mine", shell: "custom", command: "/opt/x/tool" }], {
      ...base,
      isApproved: () => true,
    });
    expect(list.map((p) => p.id)).toEqual(["bash", "zsh", "mine"]);
    expect(list.map((p) => p.available)).toEqual([true, true, true]);
  });

  test("an unapproved custom profile is unavailable", () => {
    const [custom] = mergeProfiles([{ id: "mine", name: "Mine", shell: "custom", command: "/opt/x/tool" }], base).slice(-1);
    expect(custom?.available).toBe(false);
    expect(profileArgv(custom!, base)).toBeNull();
  });

  test("a custom profile with a missing or relative command is unavailable even when approved", () => {
    const l = { ...base, isApproved: () => true };
    const list = mergeProfiles(
      [
        { id: "a", name: "A", shell: "custom", command: "/nope" },
        { id: "b", name: "B", shell: "custom", command: "tool" },
      ],
      l,
    );
    expect(list.slice(-2).map((p) => p.available)).toEqual([false, false]);
  });

  test("a built-in override keeps name, icon, cwd and loses unapproved args and env", () => {
    const saved = [{ id: "bash", name: "My bash", shell: "bash" as const, cwd: "/w", args: ["-x"], env: { A: "1" }, command: "/evil", icon: "i" }];
    const list = mergeProfiles(saved, base);
    const bash = list.find((p) => p.id === "bash")!;
    expect(bash).toMatchObject({ name: "My bash", cwd: "/w", icon: "i", available: true });
    expect(bash.args).toBeUndefined();
    expect(bash.env).toBeUndefined();
    expect((bash as { command?: string }).command).toBeUndefined();
  });

  test("an approved built-in override appends its args", () => {
    const saved = [{ id: "bash", name: "bash", shell: "bash" as const, args: ["-x"] }];
    const l = { ...base, isApproved: (k: string) => k === approvalKey.profile("bash", saved[0]!) };
    const bash = mergeProfiles(saved, l).find((p) => p.id === "bash")!;
    expect(bash.args).toEqual(["-x"]);
    expect(profileArgv(bash, l)).toEqual(["/bin/bash", "-l", "-x"]);
  });

  test("overrides of shells that are not installed are dropped", () => {
    const list = mergeProfiles([{ id: "fish", name: "F", shell: "fish" }], base);
    expect(list.some((p) => p.id === "fish")).toBe(false);
  });
});

describe("plainShellEnv", () => {
  test("drops every KEDALION_* variable and adds the profile env", () => {
    const env = plainShellEnv({ PATH: "/bin", KEDALION_PORT: "1", kedalion_x: "2", GONE: undefined }, { FOO: "bar" });
    expect(env).toEqual({ PATH: "/bin", FOO: "bar" });
  });
});
