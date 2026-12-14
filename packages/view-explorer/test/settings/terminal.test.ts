import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { terminalGroup } from "../../../terminal/src/settings";
import { settingsPages } from "../../../ui/src/core/registry";
import { pageOf, rowExtras, type CustomContext } from "../../../ui/src/settings/row-extras";
import { useDom } from "../../../ui/test/dom";
import { registerTerminalSettings, TERMINAL_KEYS, TERMINAL_PAGE } from "../../src/settings";
import { formOf, profileOf } from "../../src/settings/profile-form";

useDom();

const flush = () => new Promise((r) => setTimeout(r, 0));

let off: (() => void) | undefined;
beforeEach(() => {
  off = registerTerminalSettings({
    shells: async () => ["auto", "cmd"],
    listProfiles: async () => [{ id: "cmd", name: "Command Prompt", shell: "cmd", available: true }],
  });
});
afterEach(() => {
  off?.();
  off = undefined;
  document.body.replaceChildren();
});

function mount(key: string, value: unknown) {
  const saved: unknown[] = [];
  let stored = value;
  const host = document.createElement("div");
  document.body.append(host);
  const ctx: CustomContext = {
    key,
    value,
    get: () => stored,
    save: async (v) => {
      saved.push(v);
      stored = v;
    },
  };
  rowExtras[key]!.custom!(host, ctx);
  return { host, saved };
}

const full = {
  id: "mine",
  name: "Mine",
  shell: "custom" as const,
  command: "C:\\Tools\\x.exe",
  args: ["--a", "b c", ""],
  env: { A: "1=2" },
  cwd: "~/src",
  icon: "terminal",
  hidden: true,
  shellIntegration: false,
};

describe("page", () => {
  test("registers every key of the group", () => {
    expect(settingsPages.get().some((p) => p.id === TERMINAL_PAGE)).toBe(true);
    expect([...TERMINAL_KEYS] as string[]).toEqual(Object.keys(terminalGroup.terminal.shape).map((k) => `terminal.${k}`));
    for (const k of TERMINAL_KEYS) {
      expect(pageOf(k)).toBe(TERMINAL_PAGE);
      expect(rowExtras[k]!.description).toBeTruthy();
    }
  });
});

describe("profile form", () => {
  test("an unchanged profile round trips", () => {
    expect(profileOf(formOf(full), [full], full)).toEqual({ ok: true, profile: full });
  });

  test("a built-in id keeps its shell and needs no command", () => {
    const r = profileOf({ ...formOf(), id: "cmd" }, []);
    expect(r).toEqual({ ok: true, profile: { id: "cmd", name: "cmd", shell: "cmd" } });
  });

  test("rejects bad values", () => {
    const bad = (patch: Partial<ReturnType<typeof formOf>>) => profileOf({ ...formOf(full), id: "new", ...patch }, [full]).ok;
    expect(bad({ id: "mine" })).toBe(false);
    expect(bad({ id: "auto" })).toBe(false);
    expect(bad({ command: "x.exe" })).toBe(false);
    expect(bad({ command: "" })).toBe(false);
    expect(bad({ env: "1A=2" })).toBe(false);
    expect(bad({ cwd: "src" })).toBe(false);
  });
});

describe("controls", () => {
  test("default profile lists Auto and the profiles, and keeps an unknown value", async () => {
    const { host, saved } = mount("terminal.defaultProfile", "gone");
    await flush();
    const select = host.querySelector("select")!;
    expect([...select.options].map((o) => o.value)).toEqual(["auto", "cmd", "gone"]);
    select.value = "cmd";
    select.dispatchEvent(new Event("change"));
    expect(saved).toEqual(["cmd"]);
  });

  test("the dialog adds a profile and closes", async () => {
    const { host, saved } = mount("terminal.profiles", []);
    host.querySelector<HTMLButtonElement>("[data-add]")!.click();
    const type = (id: string, value: string) => {
      const el = document.querySelector<HTMLInputElement>(`#pf-${id}`)!;
      el.value = value;
      el.dispatchEvent(new Event("input"));
    };
    type("id", "mine");
    type("command", "/usr/bin/x");
    document.querySelector<HTMLButtonElement>('dialog [data-variant="primary"]')!.click();
    await flush();
    expect(saved).toEqual([[{ id: "mine", name: "mine", shell: "custom", command: "/usr/bin/x" }]]);
    expect(document.querySelector("dialog")).toBeNull();
  });

  test("removing a shell path saves the map without it", () => {
    const { host, saved } = mount("terminal.shellPaths", { cmd: "C:\\a.exe", wsl: "C:\\b.exe" });
    host.querySelector<HTMLButtonElement>('[data-remove="cmd"]')!.click();
    expect(saved).toEqual([{ wsl: "C:\\b.exe" }]);
  });
});
