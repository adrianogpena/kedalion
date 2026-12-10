import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { rename as fsRename } from "node:fs/promises";
import { join } from "node:path";
import { createArchives, linksOut, parseListing, runInWorker } from "../src/archive";
import type { SevenZipJob, SevenZipResult } from "../src/archive-worker";
import { fsHolder } from "../src/holder";
import { archiveList, archiveRuntime, compress, extract } from "../src/routes-archive";
import { defaultWriteDeps, writeHolder } from "../src/write";
import { code, fixture, type Fixture } from "./helpers";

const available = await runInWorker({ args: ["i"], mounts: {} }).then(
  () => true,
  () => false,
);

let f: Fixture;
beforeEach(() => {
  f = fixture();
  fsHolder.set(f.fs);
  writeHolder.set({ ...defaultWriteDeps(f.fs, { takeSaveTarget: () => false }), rename: fsRename });
  archiveRuntime.archives = createArchives();
});
afterEach(() => f.cleanup());

const fake = (results: Partial<SevenZipResult>[]) => {
  const jobs: SevenZipJob[] = [];
  const run = async (job: SevenZipJob): Promise<SevenZipResult> => {
    jobs.push(job);
    return { out: [], err: [], code: 0, ...results.shift() };
  };
  return { jobs, archives: createArchives(run) };
};

const block = (path: string, extra: Record<string, string> = {}) =>
  ["", `Path = ${path}`, "Size = 5", "Modified = 2026-01-02 03:04:05", ...Object.entries(extra).map(([k, v]) => `${k} = ${v}`)];

test("7z-wasm runs inside a Worker", () => {
  expect(available).toBe(true);
});

test("parseListing reads blocks, folders, dates and encryption", () => {
  const entries = parseListing([...block("a/b.txt", { Encrypted: "+" }), ...block("a", { Folder: "+" }), "", "Path = x\\y.txt"]);
  expect(entries.map((e) => [e.path, e.dir, e.encrypted])).toEqual([
    ["a/b.txt", false, true],
    ["a", true, false],
    ["x/y.txt", false, false],
  ]);
  expect(entries[0]!.mtime).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  expect(entries[2]!.mtime).toBe(0);
});

test("a listing is capped at 20,000 entries and says so", async () => {
  const { archives, jobs } = fake([{ out: [...block("a"), ...block("b")], capped: true }]);
  const r = await archives.list("/x/a.zip", [], 2);
  expect(r.truncated).toBe(true);
  expect(jobs[0]!.maxPaths).toBe(2);
});

test("a file that is not an archive is badArchive with 7z's first message", async () => {
  const { archives } = fake([{ code: 2, err: ["", "ERROR: Cannot open the file as archive"] }]);
  const err = await archives.list("/x/a.zip").catch((e) => e);
  expect(err.code).toBe("badArchive");
  expect(err.message).toBe("ERROR: Cannot open the file as archive");
});

test("extract refuses encrypted entries and entries leading out before extracting", async () => {
  const enc = fake([{ out: block("a.txt", { Encrypted: "+" }) }]);
  expect(await code(enc.archives.extractArchive("/x/a.zip", "/y"))).toBe("archiveEncrypted");
  expect(enc.jobs).toHaveLength(1);
  const out = fake([{ out: block("../evil.txt") }]);
  expect(await code(out.archives.extractArchive("/x/a.zip", "/y"))).toBe("archiveUnsafe");
  const abs = fake([{ out: block("/etc/passwd") }]);
  expect(await code(abs.archives.extractArchive("/x/a.zip", "/y"))).toBe("archiveUnsafe");
});

test("7z's dangerous path message is archiveUnsafe, a password error is archiveEncrypted", async () => {
  const a = fake([{ out: block("a.txt") }, { code: 2, err: ["ERROR: Dangerous link path was ignored"] }]);
  expect(await code(a.archives.extractArchive("/x/a.zip", "/y"))).toBe("archiveUnsafe");
  const b = fake([{ out: block("a.txt") }, { code: 2, err: ["ERROR: Wrong password"] }]);
  expect(await code(b.archives.extractArchive("/x/a.zip", "/y"))).toBe("archiveEncrypted");
  const c = fake([{ out: block("a.txt") }, { code: 2, err: ["boom"] }]);
  expect(await code(c.archives.extractArchive("/x/a.zip", "/y"))).toBe("badArchive");
});

test("a lone tar in a gz is listed and extracted in two steps, the tar checked again", async () => {
  const x = fake([{ out: block("data.tar") }, {}, { out: block("../up.txt") }]);
  const err = await x.archives.extractArchive("/x/data.tar.gz", "/y").catch((e) => e);
  expect(err.code).toBe("archiveUnsafe");
  expect(x.jobs).toHaveLength(3);
  expect(x.jobs[1]!.args[0]).toBe("e");
});

test("a Worker that cannot start fails every archive call with archivesUnavailable", async () => {
  const broken = createArchives(async () => {
    throw Object.assign(new Error("Archives are not available."), { code: "archivesUnavailable" });
  });
  expect(await code(broken.listArchive("/x/a.zip"))).toBe("archivesUnavailable");
  expect(await code(broken.compressArchive("/x", ["a"], "/x/a.zip", "zip"))).toBe("archivesUnavailable");
});

test.skipIf(!available)("compress, list and extract round-trip through the real Worker", async () => {
  f.file("src/a.txt", "alpha");
  f.file("src/sub/b.txt", "beta");
  const made = await compress(f.root, ["src"], "zip");
  expect(made).toEqual({ path: "src.zip", name: "src.zip" });
  expect(readdirSync(f.dir).sort()).toEqual(["src", "src.zip"]);

  const listing = await archiveList(f.root, "src.zip");
  expect(listing.truncated).toBe(false);
  expect(listing.entries.map((e) => e.path).sort()).toEqual(["src", "src/a.txt", "src/sub", "src/sub/b.txt"]);

  const out = await extract(f.root, "src.zip", "unpacked");
  expect(out).toEqual({ path: "unpacked" });
  expect(readFileSync(join(f.dir, "unpacked", "src", "sub", "b.txt"), "utf8")).toBe("beta");

  expect(await code(extract(f.root, "src.zip", "unpacked"))).toBe("exists");
  const second = await compress(f.root, ["src"], "7z");
  expect(second.name).toBe("src.7z");
  const again = await compress(f.root, ["src"], "7z");
  expect(again.name).toBe("src copy.7z");
  expect(await code(compress(f.root, ["src"], "7z", "src.7z"))).toBe("exists");
  const seven = await archiveList(f.root, "src.7z");
  expect(seven.entries.some((e) => e.path === "src/a.txt")).toBe(true);
});

test.skipIf(!available)("compress needs one parent; a stray temp file is never left", async () => {
  f.file("a/x.txt");
  f.file("b/y.txt");
  expect(await code(compress(f.root, ["a/x.txt", "b/y.txt"], "zip"))).toBe("mixedParents");
  expect(readdirSync(f.dir).sort()).toEqual(["a", "b"]);
});

test.skipIf(!available)("a tar.gz holding one tar extracts through two steps", async () => {
  f.file("t/inner.txt", "inside");
  const sub = join(f.dir, "t");
  const tar = join(f.dir, "inner.tar");
  const run = (args: string[], mounts: Record<string, string>, cwd?: string) => runInWorker({ args, mounts, cwd });
  await run(["a", "-ttar", "/out/inner.tar", "--", "inner.txt"], { "/host": sub, "/out": f.dir }, "/host");
  expect(existsSync(tar)).toBe(true);
  await run(["a", "-tgzip", "/out/inner.tar.gz", "--", "inner.tar"], { "/host": f.dir, "/out": f.dir }, "/host");
  const listing = await archiveList(f.root, "inner.tar.gz");
  expect(listing.entries.map((e) => e.path)).toEqual(["inner.txt"]);
  await extract(f.root, "inner.tar.gz", "out");
  expect(readFileSync(join(f.dir, "out", "inner.txt"), "utf8")).toBe("inside");
});

test.skipIf(!available)("a corrupt archive is badArchive and leaves no partial folder", async () => {
  f.file("bad.zip", "this is not a zip file at all");
  expect(await code(archiveList(f.root, "bad.zip"))).toBe("badArchive");
  expect(await code(extract(f.root, "bad.zip", "out"))).toBe("badArchive");
  expect(existsSync(join(f.dir, "out"))).toBe(false);
});

test("a failed extract removes the partial folder; links leading out are archiveUnsafe", async () => {
  f.file("a.zip", "x");
  archiveRuntime.archives = {
    ...createArchives(),
    extractArchive: async (_abs, to) => {
      writeFileSync(join(to, "partial.txt"), "x");
      throw new Error("disk full");
    },
  };
  await extract(f.root, "a.zip", "out").catch(() => {});
  expect(existsSync(join(f.dir, "out"))).toBe(false);

  archiveRuntime.archives = {
    ...createArchives(),
    extractArchive: async (_abs, to) => {
      try {
        symlinkSync(f.dir, join(to, "link"), "junction");
      } catch {
        mkdirSync(join(to, "skip"));
      }
    },
  };
  const result = await extract(f.root, "a.zip", "out2").catch((e) => e);
  if (process.platform === "win32" || existsSync(join(f.dir, "out2", "link"))) {
    expect(result.code).toBe("archiveUnsafe");
    expect(existsSync(join(f.dir, "out2"))).toBe(false);
  }
});

test("linksOut finds a link that leaves the folder", async () => {
  mkdirSync(join(f.dir, "in"));
  expect(await linksOut(join(f.dir, "in"))).toBe(false);
  try {
    symlinkSync(join(f.dir, ".."), join(f.dir, "in", "up"), "junction");
  } catch {
    return;
  }
  expect(await linksOut(join(f.dir, "in"))).toBe(true);
});
