import { describe, expect, test } from "bun:test";
import { format, lineCol, minify, sortKeys, validate } from "../../src/formatters/json-tools";
import { formatXml, minifyXml, validateXml } from "../../src/formatters/xml-tools";

describe("json-tools", () => {
  test("format uses 2 spaces", () => {
    expect(format('{"a":[1,2]}')).toEqual({ ok: true, text: '{\n  "a": [\n    1,\n    2\n  ]\n}' });
  });

  test("minify strips whitespace", () => {
    expect(minify('{ "a": [1, 2] }')).toEqual({ ok: true, text: '{"a":[1,2]}' });
  });

  test("validate reports line and column of the error", () => {
    const r = validate('{\n  "a": 1,\n  b: 2\n}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.line).toBe(3);
  });

  test("truncated input points at the end", () => {
    const r = validate('{"a":');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.line).toBe(1);
  });

  test("lineCol counts from 1", () => {
    expect(lineCol("ab\ncd", 4)).toEqual({ line: 2, col: 2 });
  });

  test("sortKeys sorts nested objects and keeps array order", () => {
    expect(sortKeys('{"b":1,"a":{"d":1,"c":[{"z":1,"y":2}]}}')).toEqual({
      ok: true,
      text: '{\n  "a": {\n    "c": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ],\n    "d": 1\n  },\n  "b": 1\n}',
    });
    expect(sortKeys("{").ok).toBe(false);
  });
});

describe("xml-tools", () => {
  test("format indents and keeps text-only elements inline", () => {
    expect(formatXml('<?xml version="1.0"?><a x="1"><b>hi</b><c/><!-- n --></a>')).toEqual({
      ok: true,
      text: '<?xml version="1.0"?>\n<a x="1">\n  <b>hi</b>\n  <c/>\n  <!-- n -->\n</a>',
    });
  });

  test("minify drops whitespace between tags", () => {
    expect(minifyXml("<a>\n  <b> hi </b>\n</a>")).toEqual({ ok: true, text: "<a><b>hi</b></a>" });
  });

  test("validate reports the position of a mismatch", () => {
    const r = validateXml("<a>\n<b></a>");
    expect(r).toMatchObject({ ok: false, line: 2, col: 4 });
  });

  test("validate rejects a second root and unquoted attributes", () => {
    expect(validateXml("<a/><b/>").ok).toBe(false);
    expect(validateXml("<a x=1/>").ok).toBe(false);
    expect(validateXml('<a x="1"/>').ok).toBe(true);
  });
});
