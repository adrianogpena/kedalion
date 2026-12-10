import { describe, expect, test } from "bun:test";
import { readTerminalSettings, terminalGroup } from "../src/settings";

describe("terminal settings", () => {
  test("defaults", () => {
    expect(terminalGroup.parse({})).toEqual({
      defaultProfile: "auto",
      cwd: "",
      profiles: [],
      shellPaths: {},
      shellIntegration: true,
      fontSize: 13,
      cursorStyle: "underline",
      cursorBlink: false,
      copyOnSelect: true,
      rightClickPaste: true,
      ligatures: true,
      scrollbar: "hidden",
      scrollback: 5000,
    });
  });

  test("one bad value rejects the whole group", () => {
    expect(terminalGroup.safeParse({ fontSize: 40, cursorBlink: true }).success).toBe(false);
    expect(terminalGroup.safeParse({ scrollback: 50 }).success).toBe(false);
    expect(terminalGroup.safeParse({ nope: 1 }).success).toBe(false);
    expect(readTerminalSettings({ terminal: { fontSize: 40, cursorBlink: true } }).cursorBlink).toBe(false);
    expect(readTerminalSettings({ terminal: { fontSize: 20 } }).fontSize).toBe(20);
  });

  test("profile rules", () => {
    const ok = { id: "a", name: "A", shell: "custom", command: "/bin/x", env: { A_1: "v" } };
    expect(terminalGroup.safeParse({ profiles: [ok] }).success).toBe(true);
    const bad = (p: object) => terminalGroup.safeParse({ profiles: [{ ...ok, ...p }] }).success;
    expect(bad({ command: undefined })).toBe(false);
    expect(bad({ command: "relative/x" })).toBe(false);
    expect(bad({ env: { "1BAD": "v" } })).toBe(false);
    expect(bad({ shell: "nope" })).toBe(false);
    expect(bad({ args: new Array(51).fill("x") })).toBe(false);
    expect(terminalGroup.safeParse({ profiles: [ok, ok] }).success).toBe(false);
    expect(terminalGroup.safeParse({ profiles: [{ id: "bash", name: "b", shell: "bash", args: ["-x"] }] }).success).toBe(true);
  });

  test("shellPaths keys are shell ids with absolute paths", () => {
    expect(terminalGroup.safeParse({ shellPaths: { bash: "/opt/bash" } }).success).toBe(true);
    expect(terminalGroup.safeParse({ shellPaths: { bash: "bash" } }).success).toBe(false);
    expect(terminalGroup.safeParse({ shellPaths: { nope: "/x" } }).success).toBe(false);
  });
});
