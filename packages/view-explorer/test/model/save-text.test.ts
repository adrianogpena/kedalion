import { describe, expect, test } from "bun:test";
import { forSave, toEditor, utf8Size } from "../../src/model/save-text";

const plain = { trim: true, finalNewline: true, markdown: false, eol: "LF" as const };

describe("save text", () => {
  test("line ends to \\n", () => {
    expect(toEditor("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });

  test.each([
    ["trim then final newline", "a \t\nb  ", plain, "a\nb\n"],
    ["empty stays empty", "", plain, ""],
    ["only spaces become empty", "   ", plain, ""],
    ["markdown keeps trailing spaces", "a  \nb", { ...plain, markdown: true }, "a  \nb\n"],
    ["nothing on", "a ", { ...plain, trim: false, finalNewline: false }, "a "],
    ["CRLF last", "a \nb", { ...plain, eol: "CRLF" as const }, "a\r\nb\r\n"],
    ["CR", "a\nb", { ...plain, eol: "CR" as const }, "a\rb\r"],
  ])("%s", (_, text, opts, expected) => {
    expect(forSave(text, opts)).toBe(expected);
  });

  test("utf8Size", () => {
    expect([utf8Size(""), utf8Size("a"), utf8Size("é"), utf8Size("€"), utf8Size("😀")]).toEqual([0, 1, 2, 3, 4]);
  });
});
