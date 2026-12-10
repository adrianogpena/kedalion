import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { rename as fsRename, rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { createHash } from "node:crypto";
import { fsHolder } from "../src/holder";
import { etagOf } from "../src/read";
import { copy, create, move, openDefault, outermost, remove, rename, resolveCwd, reveal, saveNew, upload, write, type WriteDeps } from "../src/write";
import { code, fixture, type Fixture } from "./helpers";

let f: Fixture;
let trashed: string[][];
let targets: Set<string>;
let deps: WriteDeps;

beforeEach(() => {
  f = fixture();
  fsHolder.set(f.fs);
  trashed = [];
  targets = new Set();
  deps = {
    fs: f.fs,
    trash: async (paths) => {
      trashed.push(paths);
      for (const p of paths) await rm(p, { recursive: true, force: true });
    },
    rename: fsRename,
    reveal: () => {},
    open: () => {},
    dialog: { takeSaveTarget: (p) => targets.delete(p) },
    saved: new Set(),
  };
});
afterEach(() => f.cleanup());

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const stream = (...parts: (string | Uint8Array)[]) =>
  (async function* () {
    for (const p of parts) yield typeof p === "string" ? new TextEncoder().encode(p) : p;
  })();

test("write returns an etag and checks it on the next write", async () => {
  const p = f.file("a.txt", "one");
  const first = await write(deps, { root: f.root, path: "a.txt", text: "two" });
  expect(first.etag).toBe(etagOf(statSync(p)));
  expect(readFileSync(p, "utf8")).toBe("two");
  writeFileSync(p, "changed elsewhere");
  expect(await code(write(deps, { root: f.root, path: "a.txt", text: "x", expected: { etag: first.etag, hash: sha("two") } }))).toBe("fileChanged");
  const again = await write(deps, { root: f.root, path: "a.txt", text: "x", expected: { etag: etagOf(statSync(p)), hash: "" } });
  expect(readFileSync(p, "utf8")).toBe("x");
  expect(again.name).toBe("a.txt");
});

test("a touch with the same hash still writes", async () => {
  const p = f.file("a.txt", "same");
  const before = await write(deps, { root: f.root, path: "a.txt", text: "same" });
  utimesSync(p, new Date(1_000_000), new Date(1_000_000));
  const out = await write(deps, { root: f.root, path: "a.txt", text: "new", expected: { etag: before.etag, hash: sha("same") } });
  expect(readFileSync(p, "utf8")).toBe("new");
  expect(out.etag).not.toBe(before.etag);
});

test("an expected file that is gone is fileChanged", async () => {
  expect(await code(write(deps, { root: f.root, path: "gone.txt", text: "x", expected: { etag: "1-1", hash: "" } }))).toBe("fileChanged");
});

test("write needs an existing parent and refuses a folder", async () => {
  f.file("d/x.txt");
  expect(await code(write(deps, { root: f.root, path: "nope/a.txt", text: "x" }))).toBe("fileNotFound");
  expect(await code(write(deps, { root: f.root, path: "d", text: "x" }))).toBe("notAFile");
  expect(await code(write(deps, { root: f.root, path: "../x.txt", text: "x" }))).toBe("badPath");
});

test("a read-only file needs unlock", async () => {
  const p = f.file("ro.txt", "old");
  chmodSync(p, 0o444);
  expect(await code(write(deps, { root: f.root, path: "ro.txt", text: "new" }))).toBe("fileReadOnly");
  expect(readFileSync(p, "utf8")).toBe("old");
  await write(deps, { root: f.root, path: "ro.txt", text: "new", unlock: true });
  expect(readFileSync(p, "utf8")).toBe("new");
  expect(statSync(p).mode & 0o200).not.toBe(0);
});

test("an atomic write removes its temp file when the rename fails", async () => {
  f.file("a.txt", "keep");
  const failing = { ...deps, rename: async () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) };
  expect(await code(write(failing, { root: f.root, path: "a.txt", text: "new" }))).toBe("accessDenied");
  expect(readdirSync(f.dir)).toEqual(["a.txt"]);
  expect(readFileSync(join(f.dir, "a.txt"), "utf8")).toBe("keep");
});

test("an unknown encoding is badRequest and a character the encoding lacks is unencodable", async () => {
  f.file("a.txt");
  expect(await code(write(deps, { root: f.root, path: "a.txt", text: "x", encoding: "koi8" as never }))).toBe("badRequest");
  expect(await code(write(deps, { root: f.root, path: "a.txt", text: "中", encoding: "windows1252" }))).toBe("unencodable");
});

test("create makes folders and files, refuses existing", async () => {
  const dir = await create(deps, { root: f.root, path: "a/b", kind: "dir" });
  expect(dir.kind).toBe("dir");
  const file = await create(deps, { root: f.root, path: "x/y/z.txt", kind: "file", text: "hi" });
  expect(file.etag).toBeTruthy();
  expect(readFileSync(join(f.dir, "x", "y", "z.txt"), "utf8")).toBe("hi");
  expect(await code(create(deps, { root: f.root, path: "x/y/z.txt", kind: "file" }))).toBe("exists");
  expect(await code(create(deps, { root: f.root, path: "", kind: "dir" }))).toBe("exists");
});

test("rename: invalid name, existing target, case-only change", async () => {
  f.file("a.txt");
  f.file("b.txt");
  expect(await code(rename(deps, { root: f.root, path: "a.txt", name: "x/y" }))).toBe("badPath");
  expect(await code(rename(deps, { root: f.root, path: "a.txt", name: "b.txt" }))).toBe("exists");
  await rename(deps, { root: f.root, path: "a.txt", name: "A.txt" });
  expect(readdirSync(f.dir).sort()).toEqual(["A.txt", "b.txt"]);
});

test("move: keepBoth, replace to the bin, exists, into itself, into parent", async () => {
  f.file("a.txt", "A");
  f.file("d/a.txt", "D");
  f.file("folder/sub/x.txt");
  expect(await code(move(deps, { root: f.root, from: "a.txt", to: "d/a.txt" }))).toBe("exists");
  const both = await move(deps, { root: f.root, from: "a.txt", to: "d/a.txt", onExisting: "keepBoth" });
  expect(both.name).toBe("a copy.txt");
  f.file("c.txt", "C");
  await move(deps, { root: f.root, from: "c.txt", to: "d/a.txt", onExisting: "replace" });
  expect(trashed).toEqual([[join(f.dir, "d", "a.txt")]]);
  expect(readFileSync(join(f.dir, "d", "a.txt"), "utf8")).toBe("C");
  expect(await code(move(deps, { root: f.root, from: "folder", to: "folder/sub/folder" }))).toBe("moveIntoSelf");
  expect(await code(move(deps, { root: f.root, from: "folder/sub", to: "folder", onExisting: "replace" }))).toBe("moveIntoParent");
});

test("move falls back to copy and bin across volumes", async () => {
  f.file("a.txt", "A");
  const cross = { ...deps, rename: async () => Promise.reject(Object.assign(new Error("x"), { code: "EXDEV" })) };
  await move(cross, { root: f.root, from: "a.txt", to: "b.txt" });
  expect(readFileSync(join(f.dir, "b.txt"), "utf8")).toBe("A");
  expect(trashed).toEqual([[join(f.dir, "a.txt")]]);
});

test("copy gives a free name and refuses copying into itself", async () => {
  f.file("a.txt", "A");
  f.file("d/x.txt");
  const c1 = await copy(deps, { root: f.root, from: "a.txt", to: "a.txt" });
  expect(c1.name).toBe("a copy.txt");
  const c2 = await copy(deps, { root: f.root, from: "a.txt", to: "a.txt" });
  expect(c2.name).toBe("a copy 2.txt");
  expect(await code(copy(deps, { root: f.root, from: "d", to: "d/inner" }))).toBe("moveIntoSelf");
});

test("delete goes to the bin; several paths are refused; nested paths reduce to the outermost", async () => {
  f.file("d/x.txt");
  f.file("e.txt");
  expect(await code(remove(deps, { root: f.root, paths: ["d", "e.txt"] }))).toBe("multiDeleteOff");
  await remove(deps, { root: f.root, paths: ["e.txt"] });
  expect(trashed).toEqual([[join(f.dir, "e.txt")]]);
  const multi = { ...deps, multiDelete: true };
  f.file("e.txt");
  await remove(multi, { root: f.root, paths: ["d/x.txt", "d", "d", "e.txt"] });
  expect(trashed[1]).toEqual([join(f.dir, "d"), join(f.dir, "e.txt")]);
  expect(outermost(["/a/b", "/a", "/a/b/c", "/c"].map((p) => p.replace(/\//g, sep)))).toHaveLength(2);
  expect(await code(remove(deps, { root: f.root, paths: [] }))).toBe("badRequest");
});

test("upload writes bytes, refuses existing, replaces via the bin and keeps both", async () => {
  const out = await upload(deps, { root: f.root, path: "up/a.bin", body: stream("abc", "def"), declared: 6 });
  expect(readFileSync(join(f.dir, "up", "a.bin"), "utf8")).toBe("abcdef");
  expect(out.size).toBe(6);
  expect(await code(upload(deps, { root: f.root, path: "up/a.bin", body: stream("x") }))).toBe("exists");
  await upload(deps, { root: f.root, path: "up/a.bin", onExisting: "replace", body: stream("new") });
  expect(trashed).toEqual([[join(f.dir, "up", "a.bin")]]);
  expect(readFileSync(join(f.dir, "up", "a.bin"), "utf8")).toBe("new");
  const both = await upload(deps, { root: f.root, path: "up/a.bin", onExisting: "keepBoth", body: stream("kept") });
  expect(both.name).toBe("a copy.bin");
  expect(readdirSync(join(f.dir, "up")).sort()).toEqual(["a copy.bin", "a.bin"].sort());
});

test("upload: cap by declared length and by streamed bytes, truncation leaves nothing", async () => {
  expect(await code(upload(deps, { root: f.root, path: "big.bin", body: stream("x"), declared: 200_000_001 }))).toBe("uploadTooLarge");
  const chunk = new Uint8Array(50_000_000);
  expect(await code(upload(deps, { root: f.root, path: "big.bin", body: stream(chunk, chunk, chunk, chunk, chunk) }))).toBe("uploadTooLarge");
  expect(readdirSync(f.dir)).toEqual([]);
  expect(await code(upload(deps, { root: f.root, path: "short.bin", body: stream("abc"), declared: 10 }))).toBe("uploadTruncated");
  const broken = (async function* () {
    yield new TextEncoder().encode("a");
    throw new Error("socket closed");
  })();
  expect(await code(upload(deps, { root: f.root, path: "cut.bin", body: broken }))).toBe("uploadTruncated");
  expect(readdirSync(f.dir)).toEqual([]);
});

test("a failed replace upload keeps the old file", async () => {
  f.file("a.bin", "old");
  expect(await code(upload(deps, { root: f.root, path: "a.bin", onExisting: "replace", body: stream("x"), declared: 5 }))).toBe("uploadTruncated");
  expect(readFileSync(join(f.dir, "a.bin"), "utf8")).toBe("old");
  expect(trashed).toEqual([]);
  expect(readdirSync(f.dir)).toEqual(["a.bin"]);
});

test("saveNew takes a dialog target once, then the remembered path; anything else is refused", async () => {
  const target = join(f.dir, "..", "saved.txt");
  expect(await code(saveNew(deps, { text: "x", target }))).toBe("notASaveTarget");
  targets.add(target);
  const out = await saveNew(deps, { text: "a\nb", eol: "CRLF", target });
  expect(readFileSync(out.path, "utf8")).toBe("a\r\nb");
  expect(await code(saveNew(deps, { text: "x", target }))).toBe("notASaveTarget");
  await saveNew(deps, { text: "again", path: out.path });
  expect(readFileSync(out.path, "utf8")).toBe("again");
  expect(await code(saveNew(deps, { text: "x", path: join(f.dir, "other.txt") }))).toBe("notASaveTarget");
  targets.add(f.dir);
  expect(await code(saveNew(deps, { text: "x", target: f.dir }))).toBe("notAFile");
  await rm(out.path);
});

test("reveal and open hand the real path to the platform; resolveCwd needs a folder", async () => {
  f.file("a.txt");
  const seen: string[] = [];
  const spy = { ...deps, reveal: (p: string) => void seen.push(`reveal ${p}`), open: (p: string) => void seen.push(`open ${p}`) };
  await reveal(spy, { root: f.root, path: "a.txt" });
  await openDefault(spy, { root: f.root, path: "a.txt" });
  expect(seen).toEqual([`reveal ${join(f.dir, "a.txt")}`, `open ${join(f.dir, "a.txt")}`]);
  expect(await code(reveal(spy, { root: f.root, path: "missing" }))).toBe("fileNotFound");
  expect(existsSync(await resolveCwd(f.root, ""))).toBe(true);
  expect(await code(resolveCwd(f.root, "a.txt"))).toBe("notADirectory");
});
