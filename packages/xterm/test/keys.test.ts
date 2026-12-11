import { describe, expect, test } from "bun:test";
import { buildKeyTable, chordOf, normalizeChord, terminalKeyAction, type KeyLike } from "../src/keys";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });
const table = buildKeyTable({}, ["Ctrl+Shift+P"]);

describe("chordOf", () => {
  test("orders modifiers and upper-cases letters", () => {
    expect(chordOf(key("c", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+C");
    expect(chordOf(key("v", { ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+V");
    expect(chordOf(key(" "))).toBe("Space");
  });
  test("modifier-only is empty", () => {
    expect(chordOf(key("Control", { ctrlKey: true }))).toBe("");
    expect(chordOf(key("Shift", { shiftKey: true }))).toBe("");
  });
  test("normalizeChord handles the plus key", () => {
    expect(normalizeChord("Ctrl+Shift++")).toBe("Ctrl+Shift++");
    expect(normalizeChord("Shift+Ctrl+k")).toBe("Ctrl+Shift+K");
  });
});

describe("terminalKeyAction", () => {
  test("Ctrl+C copies only with a selection", () => {
    expect(terminalKeyAction(key("c", { ctrlKey: true }), true, table)).toBe("copy");
    expect(terminalKeyAction(key("c", { ctrlKey: true }), false, table)).toBe("terminal");
    expect(terminalKeyAction(key("C", { ctrlKey: true, shiftKey: true }), true, table)).toBe("copy");
  });
  test("paste chords", () => {
    expect(terminalKeyAction(key("v", { ctrlKey: true }), false, table)).toBe("paste");
    expect(terminalKeyAction(key("V", { ctrlKey: true, shiftKey: true }), false, table)).toBe("paste");
  });
  test("Shift+Enter is ESC CR, plain Enter goes to the program", () => {
    expect(terminalKeyAction(key("Enter", { shiftKey: true }), false, table)).toBe("shiftEnter");
    expect(terminalKeyAction(key("Enter"), false, table)).toBe("terminal");
  });
  test("find, prev and next command, pane commands", () => {
    expect(terminalKeyAction(key("f", { ctrlKey: true, shiftKey: true }), false, table)).toBe("find");
    expect(terminalKeyAction(key("ArrowUp", { ctrlKey: true, altKey: true }), false, table)).toBe("prevCommand");
    expect(terminalKeyAction(key("ArrowDown", { ctrlKey: true, altKey: true }), false, table)).toBe("nextCommand");
    expect(terminalKeyAction(key("k", { ctrlKey: true, shiftKey: true }), false, table)).toBe("terminal.clear");
    expect(terminalKeyAction(key("=", { ctrlKey: true }), false, table)).toBe("terminal.zoomIn");
    expect(terminalKeyAction(key("+", { ctrlKey: true, shiftKey: true }), false, table)).toBe("terminal.zoomIn");
    expect(terminalKeyAction(key("0", { ctrlKey: true }), false, table)).toBe("terminal.zoomReset");
    expect(terminalKeyAction(key("v", { ctrlKey: true, altKey: true }), false, table)).toBe("terminal.pasteEdit");
  });
  test("allowed app chords pass through, others go to the shell", () => {
    expect(terminalKeyAction(key("p", { ctrlKey: true, shiftKey: true }), false, table)).toBe("app");
    expect(terminalKeyAction(key("l", { ctrlKey: true }), false, table)).toBe("terminal");
  });
  test("a modifier-only chord goes to the program", () => {
    expect(terminalKeyAction(key("Control", { ctrlKey: true }), true, table)).toBe("terminal");
  });
  test("rebinding replaces the default", () => {
    const t = buildKeyTable({ "terminal.clear": ["Ctrl+L"] });
    expect(terminalKeyAction(key("l", { ctrlKey: true }), false, t)).toBe("terminal.clear");
    expect(terminalKeyAction(key("k", { ctrlKey: true, shiftKey: true }), false, t)).toBe("terminal");
  });
});
