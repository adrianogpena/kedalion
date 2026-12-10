import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fsHolder } from "../src/holder";
import { MAX_SEARCH_HITS, searchTree, type SearchHit } from "../src/search";
import { matchAt, parseSearchQuery, typeMatches } from "../src/search-query";
import { readRoutes } from "../src/routes-read";
import { fixture, type Fixture } from "./helpers";

let f: Fixture;
afterEach(() => f?.cleanup());

const run = async (query: { q: string; content?: boolean; exclude?: string[]; now?: number }, rel = ""): Promise<SearchHit[]> => {
  const out: SearchHit[] = [];
  for await (const h of searchTree({ abs: join(f.dir, rel), rel }, { content: false, ...query }, new AbortController().signal)) out.push(h);
  return out;
};
const rc = () => ({ signal: new AbortController().signal, req: new Request("http://localhost/") });
const paths = (hits: SearchHit[]) => hits.map((h) => h.path);

describe("grammar", () => {
  const q = (s: string) => parseSearchQuery(s, 1_000_000_000_000);
  test("terms, phrases, alternatives", () => {
    expect(q('foo "bar baz"').any).toEqual([["foo", "bar baz"]]);
    expect(q("a | b").any).toEqual([["a"], ["b"]]);
    expect(q("a|b c").any).toEqual([["a"], ["b", "c"]]);
    expect(q('"unterminated phrase').any).toEqual([["unterminated phrase"]]);
    expect(q('"" x').any).toEqual([["x"]]);
    expect(q("").any).toEqual([]);
  });

  test("filters", () => {
    expect(q("type:folder|pic").types).toEqual(["dir", "image"]);
    expect(q("type:bogus").any).toEqual([["type:bogus"]]);
    expect(q("larger:10mb").minSize).toBe(10 * 1024 ** 2);
    expect(q("smaller=512k").maxSize).toBe(512 * 1024);
    expect(q("largerthan:1gb").minSize).toBe(1024 ** 3);
    expect(q("larger:2").minSize).toBe(2 * 1024 ** 2);
    expect(q("larger:1.5kb").minSize).toBe(1536);
    expect(q("larger:abc").any).toEqual([["larger:abc"]]);
    expect(q("newer:2026-01-31").after).toBe(Date.parse("2026-01-31T00:00:00Z"));
    expect(q("newer:12h").after).toBe(1_000_000_000_000 - 12 * 3_600_000);
    expect(q("older:7d").before).toBe(1_000_000_000_000 - 7 * 86_400_000);
    expect(q("newerthan:2w").after).toBe(1_000_000_000_000 - 14 * 86_400_000);
    expect(q("NEWER:1").after).toBe(1_000_000_000_000 - 86_400_000);
    expect(q("case:exact Foo").exact).toBe(true);
    expect(q("case=exact").exact).toBe(true);
  });

  test("matching", () => {
    expect(matchAt(q("foo"), "a FOO b")).toBe(2);
    expect(matchAt(q("case:exact foo"), "a FOO b")).toBe(-1);
    expect(matchAt(q("foo bar"), "bar foo")).toBe(4);
    expect(matchAt(q("x | bar"), "bar")).toBe(0);
    expect(matchAt(q(""), "anything")).toBe(0);
    expect(typeMatches(q("type:image"), "a.PNG", "file")).toBe(true);
    expect(typeMatches(q("type:image"), ".png", "file")).toBe(false);
    expect(typeMatches(q("type:dir"), "a", "dir")).toBe(true);
    expect(typeMatches(q("type:doc"), "a", "dir")).toBe(false);
  });
});

describe("searchTree", () => {
  test("names breadth first, skipped folders, exclude", async () => {
    f = fixture();
    f.file("app.ts");
    f.file("z/app2.ts");
    f.file("node_modules/app3.ts");
    f.file(".git/app4.ts");
    f.file("keep/app5.ts");
    f.file("build/app6.ts");
    expect(paths(await run({ q: "app", exclude: ["build"] }))).toEqual(["app.ts", "keep/app5.ts", "z/app2.ts"]);
    expect(paths(await run({ q: "", exclude: ["build", "keep"] })).includes("build")).toBe(false);
  });

  test("type, size and date filters", async () => {
    f = fixture();
    f.file("small.txt", "a");
    f.file("big.txt", "x".repeat(2048));
    f.file("pic.png", "p");
    mkdirSync(join(f.dir, "folder"));
    const old = new Date(2020, 0, 1);
    utimesSync(join(f.dir, "small.txt"), old, old);
    expect(paths(await run({ q: "type:dir" }))).toEqual(["folder"]);
    expect(paths(await run({ q: "type:image" }))).toEqual(["pic.png"]);
    expect(paths(await run({ q: "larger:1k" }))).toEqual(["big.txt"]);
    expect(paths(await run({ q: "smaller:1k" }))).toEqual(["pic.png", "small.txt"]);
    expect(paths(await run({ q: "older:2021-01-01" }))).toEqual(["small.txt"]);
    expect(paths(await run({ q: "newer:2021-01-01" }))).toEqual(["big.txt", "folder", "pic.png"]);
  });

  test("content hits: 20 per file, 300-char cut, binary and large skipped", async () => {
    f = fixture();
    f.file("many.txt", Array.from({ length: 30 }, (_, i) => `needle ${i}`).join("\r\n"));
    f.file("long.txt", `${"a".repeat(500)}needle${"b".repeat(500)}`);
    f.file("bin.dat", Uint8Array.of(0, 110, 101, 101, 100, 108, 101));
    f.file("huge.txt", `needle\n${"x".repeat(1_000_001)}`);
    const hits = await run({ q: "needle", content: true });
    const many = hits.filter((h) => h.path === "many.txt");
    expect(many).toHaveLength(20);
    expect(many[0]).toMatchObject({ line: 1, text: "needle 0" });
    const long = hits.find((h) => h.path === "long.txt")!;
    expect(long.text!.length).toBe(300);
    expect(long.text!.startsWith("a".repeat(100) + "needle")).toBe(true);
    expect(hits.some((h) => h.path === "bin.dat" && h.line)).toBe(false);
    expect(hits.some((h) => h.path === "huge.txt")).toBe(false);
  });

  test("abort stops the walk", async () => {
    f = fixture();
    f.file("a.txt");
    const ac = new AbortController();
    ac.abort();
    const out: SearchHit[] = [];
    for await (const h of searchTree({ abs: f.dir, rel: "" }, { q: "", content: false }, ac.signal)) out.push(h);
    expect(out).toEqual([]);
  });
});

describe("routes", () => {
  const impl = (id: string) => readRoutes.find((r) => r.def.id === id)!;
  const collect = async (it: unknown) => {
    const out: SearchHit[] = [];
    for await (const h of it as AsyncIterable<SearchHit>) out.push(h);
    return out;
  };

  test("the route table", () => {
    expect(readRoutes.map((r) => r.def.id)).toEqual(["files.list", "files.stat", "files.read", "files.tail", "files.sqlite", "files.search", "files.names"]);
    expect(impl("files.search").def.stream).toBeDefined();
    expect(impl("files.names").def.stream).toBeDefined();
  });

  test("search caps at 5000 hits", async () => {
    f = fixture();
    fsHolder.set(f.fs);
    for (let d = 0; d < 51; d++) for (let i = 0; i < 100; i++) f.file(`d${d}/f${i}.txt`);
    const hits = await collect(impl("files.search").handler({ root: f.root, q: "f", content: false, exclude: [] }, rc()));
    expect(hits).toHaveLength(MAX_SEARCH_HITS);
  }, 60_000);

  test("names lists paths below a folder with excludes", async () => {
    f = fixture();
    fsHolder.set(f.fs);
    f.file("sub/a.txt");
    f.file("sub/skip/b.txt");
    const hits = await collect(impl("files.names").handler({ root: f.root, path: "sub", exclude: ["skip"] }, rc()));
    expect(paths(hits)).toEqual(["sub/a.txt"]);
  });

  test("list route returns entries", async () => {
    f = fixture();
    fsHolder.set(f.fs);
    f.file("a.txt");
    const r = (await impl("files.list").handler({ root: f.root, path: "" }, rc())) as { entries: { name: string }[] };
    expect(r.entries.map((e) => e.name)).toEqual(["a.txt"]);
  });
});
