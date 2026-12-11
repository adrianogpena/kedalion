import { describe, expect, test } from "bun:test";
import { continuationOf, createPasteHistory, pasteNeedsWarning, pasteSummary, placeholderAt, sanitizePaste, trimCopied } from "../src/paste";

describe("pasteNeedsWarning", () => {
  test("multi-line or over 5120 characters", () => {
    expect(pasteNeedsWarning("ls")).toBe(false);
    expect(pasteNeedsWarning("a\nb")).toBe(true);
    expect(pasteNeedsWarning("a\rb")).toBe(true);
    expect(pasteNeedsWarning("x".repeat(5120))).toBe(false);
    expect(pasteNeedsWarning("x".repeat(5121))).toBe(true);
  });
});

describe("sanitizePaste", () => {
  test("strips CSI, OSC, DCS and injected bracketed-paste end markers", () => {
    const text = "a\x1b[31mb\x1b]0;title\x07c\x1bPdata\x1b\\d\x1b[201~e";
    expect(sanitizePaste(text, { bracketed: true })).toBe("abcde");
  });
  test("drops control characters but keeps tab and newline", () => {
    expect(sanitizePaste("a\tb\x00\x07\x7f\nc", { bracketed: true })).toBe("a\tb\nc");
  });
  test("CRLF and lone CR become newlines, trailing whitespace dropped", () => {
    expect(sanitizePaste("a\r\nb\rc\n\n  ", { bracketed: true })).toBe("a\nb\nc");
  });
  test("joins with the shell continuation when not bracketed", () => {
    expect(sanitizePaste("a\nb", { bracketed: false, shell: "bash" })).toBe("a \\\nb");
    expect(sanitizePaste("a\nb", { bracketed: false, shell: "pwsh" })).toBe("a `\nb");
    expect(sanitizePaste("a\nb", { bracketed: false, shell: "cmd" })).toBe("a ^\nb");
    expect(sanitizePaste("a\nb", { bracketed: false })).toBe("a b");
  });
  test("continuationOf covers the listed shells", () => {
    for (const s of ["bash", "zsh", "sh", "fish", "git-bash", "wsl"]) expect(continuationOf(s)).toBe(" \\\n");
  });
});

describe("pasteSummary", () => {
  test("counts lines and cuts the preview", () => {
    const s = pasteSummary("1\n2\n3\n4\n5\n6\n");
    expect(s.lines).toBe(6);
    expect(s.preview.endsWith("\n…")).toBe(true);
  });
});

describe("trimCopied and placeholders", () => {
  test("trims trailing spaces per line", () => {
    expect(trimCopied("a  \nb \n")).toBe("a\nb\n");
  });
  test("placeholderAt prefers under the column, then before, then first", () => {
    const text = "[Pasted text #1 +3 lines] x [Pasted text #2]";
    expect(placeholderAt(text, 3)).toEqual({ n: 1, lines: 3 });
    expect(placeholderAt(text, 26)).toEqual({ n: 1, lines: 3 });
    expect(placeholderAt(text, 38)).toEqual({ n: 2, lines: 0 });
    expect(placeholderAt("none", 0)).toBeNull();
  });
  test("history keeps the last 10 numbered pastes", () => {
    const h = createPasteHistory();
    for (let i = 1; i <= 12; i++) expect(h.add(`p${i}`)).toBe(i);
    expect(h.get(1)).toBeUndefined();
    expect(h.get(3)).toBe("p3");
    expect(h.get(12)).toBe("p12");
  });
});
