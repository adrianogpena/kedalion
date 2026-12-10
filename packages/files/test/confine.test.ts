import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { segmentsOf } from "../src/confine";
import { createRootTable, createRootedFs } from "../src/service";
import { code, fixture, outsideDir, type Fixture } from "./helpers";

let f: Fixture;
afterEach(() => f?.cleanup());

describe("path rules", () => {
  const bad = ["../x", "a/../b", "/abs", "\\abs", "C:/x", "c:x", "a:b", "file.txt:stream", "dot.", "space ", "con", "CON.txt", "nul", "com1", "lpt9.log", "com¹", "a\0b", "a/.."];
  for (const p of bad) test(`refuses ${JSON.stringify(p)}`, () => expect(() => segmentsOf(p)).toThrow());

  test("splits on both separators and drops . and empty segments", () => {
    expect(segmentsOf("a\\b//./c")).toEqual(["a", "b", "c"]);
    expect(segmentsOf("")).toEqual([]);
  });

  test("locate answers badPath", async () => {
    f = fixture();
    expect(await code(f.fs.locate(f.root, "../x"))).toBe("badPath");
  });
});

describe("roots", () => {
  test("unknown root is rootNotFound", async () => {
    f = fixture();
    expect(await code(f.fs.locate("nope", ""))).toBe("rootNotFound");
    const roots = createRootTable();
    const id = roots.register(join(f.dir, "missing"));
    expect(await code(createRootedFs({ roots }).locate(id, ""))).toBe("rootNotFound");
  });

  test("missing file with mustExist is fileNotFound", async () => {
    f = fixture();
    expect(await code(f.fs.locate(f.root, "nope.txt", { mustExist: true }))).toBe("fileNotFound");
    expect((await f.fs.locate(f.root, "nope.txt")).entry).toBeUndefined();
  });
});

describe("links", () => {
  test("a link out is external, read-only and refused without readOut", async () => {
    f = fixture();
    const out = outsideDir(f);
    writeFileSync(join(out, "secret.txt"), "hi");
    symlinkSync(out, join(f.dir, "lnk"), "junction");
    const loc = await f.fs.locate(f.root, "lnk/secret.txt", { mustExist: true, readOut: true });
    expect(loc.external).toBe(true);
    expect(loc.entry?.readOnly).toBe(true);
    expect(await code(f.fs.locate(f.root, "lnk/secret.txt", { mustExist: true }))).toBe("outsideRoot");
    const link = await f.fs.locate(f.root, "lnk", { mustExist: true, readOut: true });
    expect(link.entry).toMatchObject({ kind: "link", target: "dir", external: true });
    rmSync(out, { recursive: true, force: true });
  });

  test("a dangling link is refused", async () => {
    f = fixture();
    const out = outsideDir(f);
    symlinkSync(out, join(f.dir, "gone"), "junction");
    rmSync(out, { recursive: true, force: true });
    expect(await code(f.fs.locate(f.root, "gone", { readOut: true }))).toBe("outsideRoot");
    expect(await code(f.fs.locate(f.root, "gone/x", { readOut: true }))).toBe("outsideRoot");
  });

  test("destructive acts on the link, recheck refuses a swapped-in link", async () => {
    f = fixture();
    const out = outsideDir(f);
    mkdirSync(join(f.dir, "d"));
    const loc = await f.fs.locate(f.root, "d/new.txt", { destructive: true });
    await f.fs.recheck(loc);
    rmSync(join(f.dir, "d"), { recursive: true });
    symlinkSync(out, join(f.dir, "d"), "junction");
    expect(await code(f.fs.recheck(loc))).toBe("outsideRoot");
    expect(await code(f.fs.locate(f.root, "d/new.txt", { destructive: true }))).toBe("outsideRoot");
    const self = await f.fs.locate(f.root, "d", { destructive: true });
    expect(self.entryPath).toBe(join(f.dir, "d"));
    rmSync(out, { recursive: true, force: true });
  });
});
