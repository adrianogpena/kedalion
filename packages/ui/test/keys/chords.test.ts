import { describe, expect, test } from "bun:test";
import { chordFromEvent, normalizeBinding, normalizeChord } from "../../src/keys/chords";

describe("normalizeChord", () => {
  test("orders modifiers and upper-cases letters", () => {
    expect(normalizeChord("shift+ctrl+p")).toBe("Ctrl+Shift+P");
    expect(normalizeChord("Meta+Alt+Shift+Ctrl+x")).toBe("Ctrl+Alt+Shift+Meta+X");
  });
  test("accepts aliases", () => {
    expect(normalizeChord("control+esc")).toBe("Ctrl+Escape");
    expect(normalizeChord("cmd+option+del")).toBe("Alt+Meta+Delete");
    expect(normalizeChord("ctl+up")).toBe("Ctrl+ArrowUp");
    expect(normalizeChord("ctrl+minus")).toBe("Ctrl+-");
    expect(normalizeChord("ctrl+plus")).toBe("Ctrl++");
  });
  test("plus key", () => {
    expect(normalizeChord("Ctrl++")).toBe("Ctrl++");
    expect(normalizeChord("+")).toBe("+");
  });
  test("function and named keys", () => {
    expect(normalizeChord("f1")).toBe("F1");
    expect(normalizeChord("F24")).toBe("F24");
    expect(normalizeChord("F25")).toBeUndefined();
    expect(normalizeChord("ctrl+space")).toBe("Ctrl+Space");
    expect(normalizeChord("pagedown")).toBe("PageDown");
  });
  test("printable characters stay as typed", () => {
    expect(normalizeChord("Ctrl+,")).toBe("Ctrl+,");
    expect(normalizeChord("Shift+?")).toBe("Shift+?");
  });
  test("rejects unknown", () => {
    expect(normalizeChord("Ctrl+Foo")).toBeUndefined();
    expect(normalizeChord("Hyper+A")).toBeUndefined();
    expect(normalizeChord("Ctrl+")).toBeUndefined();
    expect(normalizeChord("")).toBeUndefined();
    expect(normalizeChord("A".repeat(101))).toBeUndefined();
  });
});

describe("normalizeBinding", () => {
  test("one to three chords", () => {
    expect(normalizeBinding("ctrl+k  ctrl+s")).toBe("Ctrl+K Ctrl+S");
    expect(normalizeBinding("a b c")).toBe("A B C");
    expect(normalizeBinding("a b c d")).toBeUndefined();
    expect(normalizeBinding("")).toBeUndefined();
    expect(normalizeBinding("ctrl+k nope+x")).toBeUndefined();
  });
});

describe("chordFromEvent", () => {
  test("letters and digits come from code", () => {
    expect(chordFromEvent({ key: "p", code: "KeyP", ctrlKey: true, shiftKey: true })).toBe("Ctrl+Shift+P");
    expect(chordFromEvent({ key: "!", code: "Digit1", shiftKey: true })).toBe("Shift+1");
    expect(chordFromEvent({ key: "ы", code: "KeyS", ctrlKey: true })).toBe("Ctrl+S");
  });
  test("other keys come from key", () => {
    expect(chordFromEvent({ key: "ArrowUp", code: "ArrowUp", ctrlKey: true, altKey: true })).toBe("Ctrl+Alt+ArrowUp");
    expect(chordFromEvent({ key: ",", code: "Comma", ctrlKey: true })).toBe("Ctrl+,");
    expect(chordFromEvent({ key: " ", code: "Space" })).toBe("Space");
    expect(chordFromEvent({ key: "F5", code: "F5" })).toBe("F5");
  });
  test("modifier-only and unknown keys are ignored", () => {
    expect(chordFromEvent({ key: "Control", code: "ControlLeft", ctrlKey: true })).toBeUndefined();
    expect(chordFromEvent({ key: "Dead", code: "Quote" })).toBeUndefined();
    expect(chordFromEvent({ key: "MediaPlay", code: "" })).toBeUndefined();
  });
});
