import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "@kedalion/platform/sqlite";
import { decodeText, detectEncoding, detectEol, encodeText, isBinary } from "../src/encoding";
import { fsHolder } from "../src/holder";
import { list, read, sqlite, statEntry, tail } from "../src/read";
import { rawResponse } from "../src/raw";
import { code, fixture, outsideDir, type Fixture } from "./helpers";

let f: Fixture;
afterEach(() => f?.cleanup());

describe("encoding", () => {
  test("detects BOMs, utf8 and windows1252", () => {
    expect(detectEncoding(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61))).toBe("utf8bom");
    expect(detectEncoding(Uint8Array.of(0xff, 0xfe, 0x61, 0))).toBe("utf16le");
    expect(detectEncoding(Uint8Array.of(0xfe, 0xff, 0, 0x61))).toBe("utf16be");
    expect(detectEncoding(new TextEncoder().encode("héllo"))).toBe("utf8");
    expect(detectEncoding(Uint8Array.of(0x68, 0xe9))).toBe("windows1252");
    const cut = new TextEncoder().encode("é").subarray(0, 1);
    expect(detectEncoding(cut, true)).toBe("utf8");
    expect(detectEncoding(cut)).toBe("windows1252");
  });

  test("round trips every encoding and refuses unencodable text", () => {
    for (const enc of ["utf8", "utf8bom", "utf16le", "utf16be", "windows1252"] as const) {
      expect(decodeText(encodeText("café €", enc), enc)).toBe("café €");
    }
    expect(() => encodeText("日本", "windows1252")).toThrow(/Windows-1252/);
  });

  test("eol and binary", () => {
    expect(detectEol("a\r\nb\n")).toBe("CRLF");
    expect(detectEol("a\nb\r\n")).toBe("LF");
    expect(detectEol("a\rb")).toBe("CR");
    expect(detectEol("abc", "LF")).toBe("LF");
    expect(isBinary(Uint8Array.of(1, 0, 2))).toBe(true);
    for (const magic of [[0x25, 0x50, 0x44, 0x46, 0x2d], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0x50, 0x4b, 3, 4], [0x1f, 0x8b], [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]]) {
      expect(isBinary(Uint8Array.from(magic))).toBe(true);
    }
    expect(isBinary(new TextEncoder().encode("plain"))).toBe(false);
  });
});

describe("list and stat", () => {
  test("sort modes", async () => {
    f = fixture();
    mkdirSync(join(f.dir, "b-dir"));
    mkdirSync(join(f.dir, "a-dir"));
    f.file("z.txt");
    f.file("a.zip");
    f.file("m.md");
    const old = new Date(2020, 1, 1);
    utimesSync(join(f.dir, "z.txt"), old, old);
    const names = async (sort?: "default" | "mixed" | "filesFirst" | "type" | "modified") => (await list(f.fs, f.root, "", { sort })).entries.map((e) => e.name);
    expect(await names()).toEqual(["a-dir", "b-dir", "a.zip", "m.md", "z.txt"]);
    expect(await names("mixed")).toEqual(["a-dir", "a.zip", "b-dir", "m.md", "z.txt"]);
    expect(await names("filesFirst")).toEqual(["a.zip", "m.md", "z.txt", "a-dir", "b-dir"]);
    expect(await names("type")).toEqual(["a-dir", "b-dir", "m.md", "z.txt", "a.zip"]);
    const modified = await names("modified");
    expect(modified.slice(0, 2)).toEqual(["a-dir", "b-dir"]);
    expect(modified.at(-1)).toBe("z.txt");
  });

  test("exclude drops or marks, folder prefix included", async () => {
    f = fixture();
    f.file("src/a.log");
    f.file("src/b.ts");
    f.file("c.log");
    expect((await list(f.fs, f.root, "src", { exclude: ["src/*.log"] })).entries.map((e) => e.name)).toEqual(["b.ts"]);
    const all = (await list(f.fs, f.root, "", { exclude: ["*.log"], all: true })).entries;
    expect(all.find((e) => e.name === "c.log")?.excluded).toBe(true);
    expect(all.find((e) => e.name === "src")?.excluded).toBeUndefined();
    expect(await code(list(f.fs, f.root, "c.log"))).toBe("notADir");
  });

  test("stat carries the etag and marks external links", async () => {
    f = fixture();
    f.file("a.txt", "abc");
    const s = await statEntry(f.fs, f.root, "a.txt");
    expect(s).toMatchObject({ name: "a.txt", kind: "file", size: 3 });
    expect(s.etag).toMatch(/^[\d.]+-3$/);
    const out = outsideDir(f);
    symlinkSync(out, join(f.dir, "lnk"), "junction");
    const entries = (await list(f.fs, f.root, "")).entries;
    expect(entries.find((e) => e.name === "lnk")).toMatchObject({ kind: "link", target: "dir", external: true });
    expect((await statEntry(f.fs, f.root, "")).kind).toBe("dir");
  });
});

describe("read", () => {
  test("text, eol, etag, hash, encodings", async () => {
    f = fixture();
    f.file("u.txt", "a\r\nb");
    const r = await read(f.fs, f.root, "u.txt");
    expect(r).toMatchObject({ text: "a\r\nb", encoding: "utf8", eol: "CRLF", truncated: false, size: 4 });
    f.file("bom.txt", Uint8Array.of(0xef, 0xbb, 0xbf, 0x68, 0x69));
    expect(await read(f.fs, f.root, "bom.txt")).toMatchObject({ text: "hi", encoding: "utf8bom" });
    f.file("u16.txt", encodeText("hi\n", "utf16le"));
    expect(await read(f.fs, f.root, "u16.txt")).toMatchObject({ text: "hi\n", encoding: "utf16le", eol: "LF" });
    f.file("w.txt", Uint8Array.of(0x63, 0x61, 0x66, 0xe9));
    expect(await read(f.fs, f.root, "w.txt")).toMatchObject({ text: "café", encoding: "windows1252" });
  });

  test("hash is the sha256 of the bytes", async () => {
    f = fixture();
    f.file("h.txt", "abc");
    const r = await read(f.fs, f.root, "h.txt");
    expect("hash" in r && r.hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("binary and truncated", async () => {
    f = fixture();
    f.file("b.bin", Uint8Array.of(1, 2, 0, 3));
    expect(await read(f.fs, f.root, "b.bin")).toMatchObject({ binary: true, size: 4 });
    f.file("pdf.txt", "%PDF-1.4 hello");
    expect(await read(f.fs, f.root, "pdf.txt")).toMatchObject({ binary: true });
    f.file("big.txt", "x".repeat(5_000_010));
    const big = await read(f.fs, f.root, "big.txt");
    expect("text" in big && big.text.length).toBe(5_000_000);
    expect(big).toMatchObject({ truncated: true, size: 5_000_010 });
    expect(await code(read(f.fs, f.root, ""))).toBe("notAFile");
  });

  test("a file below an external link is read-only", async () => {
    f = fixture();
    const out = outsideDir(f);
    writeFileSync(join(out, "o.txt"), "o");
    symlinkSync(out, join(f.dir, "lnk"), "junction");
    expect(await read(f.fs, f.root, "lnk/o.txt")).toMatchObject({ text: "o", readOnly: true });
  });
});

describe("tail", () => {
  test("from, partial line, whole lines", async () => {
    f = fixture();
    const p = f.file("l.log", "one\ntwo\nthr");
    let c = await tail(f.fs, f.root, "l.log", { from: 0 });
    expect(c).toMatchObject({ from: 0, to: 8, text: "one\ntwo\n", partial: "thr", size: 11 });
    appendFileSync(p, "ee\nfour\n");
    c = await tail(f.fs, f.root, "l.log", { from: 8 });
    expect(c).toMatchObject({ from: 8, text: "three\nfour\n" });
    expect(c.partial).toBeUndefined();
  });

  test("last max bytes cut the first partial line", async () => {
    f = fixture();
    f.file("l.log", "alpha\nbeta\ngamma\n");
    const c = await tail(f.fs, f.root, "l.log", { max: 9 });
    expect(c.text).toBe("gamma\n");
    expect(c.from).toBe(11);
  });

  test("reset, notText", async () => {
    f = fixture();
    f.file("l.log", "abc\n");
    expect(await tail(f.fs, f.root, "l.log", { from: 100 })).toMatchObject({ reset: true, size: 4, text: "" });
    f.file("b.log", Uint8Array.of(1, 0, 2));
    expect(await code(tail(f.fs, f.root, "b.log"))).toBe("notText");
  });
});

describe("sqlite", () => {
  test("tables, paging, cells", async () => {
    f = fixture();
    const file = join(f.dir, "a.db");
    const db = openDb(file);
    db.exec("CREATE TABLE t (id INTEGER, name TEXT, data BLOB, big INTEGER); CREATE VIEW v AS SELECT id FROM t;");
    for (let i = 0; i < 250; i++) db.run("INSERT INTO t VALUES (?, ?, ?, ?)", [i, i === 0 ? null : `n${i}`, new Uint8Array(3), i === 1 ? 9223372036854775807n : 1]);
    db.close();
    const page = await sqlite(f.fs, f.root, "a.db");
    expect(page.tables).toEqual([{ name: "t", view: false }, { name: "v", view: true }]);
    expect(page).toMatchObject({ table: "t", total: 250, offset: 0, columns: ["id", "name", "data", "big"] });
    expect(page.rows).toHaveLength(200);
    expect(page.rows[0]).toEqual([0, null, "<blob 3 bytes>", 1]);
    expect(page.rows[1]![3]).toBe("9223372036854775807");
    const next = await sqlite(f.fs, f.root, "a.db", { table: "t", offset: 200 });
    expect(next.rows).toHaveLength(50);
    expect((await sqlite(f.fs, f.root, "a.db", { table: "v" })).columns).toEqual(["id"]);
  });

  test("not a database", async () => {
    f = fixture();
    f.file("x.db", "this is not a sqlite database at all, just text.........");
    expect(await code(sqlite(f.fs, f.root, "x.db"))).toBe("notSqlite");
  });
});

describe("raw", () => {
  test("headers, limit, too large", async () => {
    f = fixture();
    fsHolder.set(f.fs);
    f.file("a.json", "0123456789");
    const r = await rawResponse(f.root, "a.json");
    expect(await r.text()).toBe("0123456789");
    expect(r.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-disposition")).toBe("inline");
    expect(await (await rawResponse(f.root, "a.json", 4)).text()).toBe("0123");
    f.file("x.weird", "z");
    expect((await rawResponse(f.root, "x.weird")).headers.get("content-type")).toBe("application/octet-stream");
  });
});
