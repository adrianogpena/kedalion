import { describe, expect, test } from "bun:test";
import { parseEnv } from "../../src/model/env";
import { parseHar } from "../../src/model/har";
import { parseNotebook } from "../../src/model/notebook";
import { nextSort, parseTable, type TableData, viewRows } from "../../src/model/table";

const table = (name: string, text: string) => parseTable(name, text) as TableData;

describe("table", () => {
  test("RFC 4180 fields and delimiters", () => {
    expect(table("a.csv", 'a,b\r\n"x,""y""\nz",2\r\n')).toMatchObject({ header: ["a", "b"], rows: [['x,"y"\nz', "2"]] });
    expect(table("a.csv", "a;b,c;d\n1;2;3").header).toEqual(["a", "b,c", "d"]);
    expect(table("a.tsv", "a,b\tc\n1\t2").header).toEqual(["a,b", "c"]);
    expect(table("a.csv", "")).toEqual({ header: [], types: [], rows: [] });
    expect(table("a.csv", "﻿a\n1").header).toEqual(["a"]);
  });

  test("odd quotes do not fail", () => {
    expect(table("a.csv", 'a,b\n5" pipe,"open\nnext,1').rows).toEqual([['5" pipe', "open\nnext,1"]]);
  });

  test("short and long rows", () => {
    expect(table("a.csv", "a,b\n1\n1,2,3")).toMatchObject({ header: ["a", "b", ""], rows: [["1", null, null], ["1", "2", "3"]] });
  });

  test("column types", () => {
    const data = table("a.csv", "n,d,b,t,e\n1,2026-01-02,true,1,\nNULL,2026-01-02T10:00:00Z,false,x,NULL\n-2.5,,,2,");
    expect(data.types).toEqual(["number", "date", "boolean", "text", "text"]);
    expect(table("a.csv", `n\n${"1\n".repeat(60)}x`).types).toEqual(["number"]);
  });

  test("sort and filter over all rows", () => {
    const { rows } = table("a.csv", `n,s\n${Array.from({ length: 2500 }, (_, i) => `${i},row${i}`).join("\n")}`);
    const cells = (r: (string | null)[]) => r;
    expect(viewRows(rows, cells, "ROW2499", null).length).toBe(1);
    expect(viewRows(rows, cells, "", { column: 0, desc: true })[0]).toEqual(["2499", "row2499"]);
    expect(viewRows(rows, cells, "", { column: 1, desc: false })[2]).toEqual(["2", "row2"]);
    expect(viewRows(rows, cells, "", null)).toBe(rows);
    const asc = nextSort(null, 1);
    const desc = nextSort(asc, 1);
    expect([asc, desc, nextSort(desc, 1), nextSort(desc, 0)]).toEqual([{ column: 1, desc: false }, { column: 1, desc: true }, null, { column: 0, desc: false }]);
  });

  test("5 MB under 2 s", () => {
    const line = '12345,"some, quoted text",2026-01-02,true\n';
    const text = `a,b,c,d\n${line.repeat(Math.ceil((5 * 1024 * 1024) / line.length))}`;
    const start = performance.now();
    const data = table("big.csv", text);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(data.types).toEqual(["number", "text", "date", "boolean"]);
  });
});

describe("env", () => {
  test("comments, export and quotes", () => {
    const lines = parseEnv("# c=1\r\nexport A=\"x y\"\nB='z'\nC = a=b \nD=\"\n\nnoise");
    expect(lines.map((l) => [l.key, l.value, l.comment])).toEqual([
      [null, "", true],
      ["A", "x y", false],
      ["B", "z", false],
      ["C", "a=b", false],
      ["D", '"', false],
      [null, "", false],
      [null, "", false],
    ]);
  });
});

describe("notebook", () => {
  test("cells and outputs", () => {
    const nb = parseNotebook(
      JSON.stringify({
        cells: [
          { cell_type: "markdown", source: ["# a\n", "b"] },
          {
            cell_type: "code",
            execution_count: 3,
            source: "x",
            outputs: [
              { output_type: "error", traceback: ["\u001b[0;31mBoom\u001b[0m", "at"] },
              { output_type: "error", ename: "E", evalue: "v" },
              { output_type: "stream", text: ["\u001b[32mok\u001b[0m"] },
              { output_type: "display_data", data: { "image/png": "ab\ncd\n", "text/plain": "img" } },
              { output_type: "execute_result", data: { "text/plain": ["1"] } },
              { output_type: "display_data", data: { "text/html": "<b>" } },
            ],
          },
          null,
        ],
      }),
    );
    expect(nb).toEqual({
      language: "python",
      cells: [
        { kind: "markdown", source: "# a\nb", count: null, outputs: [] },
        {
          kind: "code",
          source: "x",
          count: 3,
          outputs: [
            { kind: "error", text: "Boom\nat" },
            { kind: "error", text: "E: v" },
            { kind: "stream", text: "ok" },
            { kind: "image", mime: "image/png", data: "abcd" },
            { kind: "text", text: "1" },
          ],
        },
        { kind: "raw", source: "", count: null, outputs: [] },
      ],
    });
  });

  test.each(["{", "null", "[]", '{"cells":1}', '{"cells":[{"source":[{"toString":1}]}]}'])("broken %s", (text) => {
    expect(parseNotebook(text)).toHaveProperty("error");
  });
});

describe("har", () => {
  test("rows, classes and summary", () => {
    const entry = (method: string, status: number, size: number) => ({
      time: 12.6,
      request: { method, url: "http://x" },
      response: { status, content: { size, mimeType: "text/html; charset=utf-8" } },
    });
    const har = parseHar(JSON.stringify({ log: { entries: [entry("GET", 200, 10), entry("PATCH", 301, -1), entry("DELETE", 404, 5), entry("HEAD", 0, 0), null] } }));
    if ("error" in har) throw new Error(har.error);
    expect(har.summary).toEqual({ count: 5, bytes: 15 });
    expect(har.rows[0]!.cells).toEqual(["GET", "http://x", "200", "text/html", "10", "13"]);
    expect(har.rows.map((r) => [r.methodClass, r.statusClass])).toEqual([["get", "2xx"], ["write", "3xx"], ["delete", "4xx"], [null, null], [null, null]]);
    expect(viewRows(har.rows, (r) => r.cells, "", { column: 4, desc: true })[0]!.cells[4]).toBe("10");
  });

  test.each(["{", "null", "{}", '{"log":{"entries":{}}}', '{"log":{"entries":[{"request":{"method":{"toString":1}}}]}}'])("broken %s", (text) => {
    expect(parseHar(text)).toHaveProperty("error");
  });
});
