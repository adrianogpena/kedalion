import { describe, expect, test } from "bun:test";
import { jsonError, jsonTool, lineCol, xmlTool } from "../../src/panels/misc/format";
import { runTool } from "../../src/panels/misc/formatters";

describe("json", () => {
  const src = '{"z":1,"a":{"y":[1,2],"b":null}}';

  test("format, minify and sort keys round trip", () => {
    const f = jsonTool(src, "format");
    expect(f.ok && f.text).toBe(JSON.stringify(JSON.parse(src), null, 2));
    const m = jsonTool(f.ok ? f.text : "", "minify");
    expect(m.ok && m.text).toBe(src);
    const s = jsonTool(src, "sort");
    expect(s.ok && Object.keys(JSON.parse(s.text))).toEqual(["a", "z"]);
  });

  test("validate reports the position of the first error", () => {
    expect(jsonError('{"a":1}')).toBeNull();
    expect(jsonError('{"a":1,}')?.pos).toBe(7);
    expect(jsonError('{"a" 1}')?.pos).toBe(5);
    expect(jsonError("[1,2")?.pos).toBe(4);
    expect(jsonError('"abc')?.pos).toBe(0);
    expect(jsonError("{} x")?.pos).toBe(3);
  });

  test("the panel message names position, line and column", () => {
    const r = runTool("json", "validate", '{\n  "a": tru\n}');
    expect(r.err).toBe(true);
    expect(r.msg).toContain("Invalid JSON at position 9 (line 2, column 8)");
    expect(runTool("json", "validate", src)).toEqual({ text: src, msg: "Valid JSON.", err: false });
  });

  test("line and column", () => {
    expect(lineCol("ab\ncd", 4)).toEqual({ line: 2, col: 2 });
  });
});

describe("xml", () => {
  const src = '<?xml version="1.0"?><a><b id="1">x</b><c/><!-- n --></a>';

  test("format then minify equals minify", () => {
    const f = xmlTool(src, "format");
    expect(f.ok && f.text).toBe(['<?xml version="1.0"?>', "<a>", '  <b id="1">x</b>', "  <c/>", "  <!-- n -->", "</a>"].join("\n"));
    const m1 = xmlTool(src, "minify");
    const m2 = xmlTool(f.ok ? f.text : "", "minify");
    expect(m1.ok && m1.text).toBe(src);
    expect(m2.ok && m2.text).toBe(src);
  });

  test("validate reports positions", () => {
    expect(xmlTool("<a><b></a>", "validate")).toEqual({ ok: false, error: { pos: 6, reason: "Expected </b> but found </a>" } });
    expect(xmlTool("<a><b>", "validate")).toMatchObject({ ok: false, error: { pos: 3, reason: "Unclosed <b>" } });
    expect(xmlTool("<a/><b/>", "validate")).toMatchObject({ ok: false, error: { pos: 4 } });
    expect(xmlTool("<a x=1/>", "validate")).toMatchObject({ ok: false });
    expect(xmlTool("<a>ok</a>", "validate").ok).toBe(true);
    expect(xmlTool("", "validate")).toMatchObject({ ok: false });
  });
});
