import { describe, expect, test } from "bun:test";
import { uploadEntries } from "../../src/dnd/upload";
import { createFakes, dir, file, osDir, osFile } from "./fakes";

const DISK = { lib: [file("A.ts"), file("b.ts"), dir("sub")] };
const DEST = { project: "p", path: "lib" };

function run(entries: FileSystemEntry[], opts: Parameters<typeof createFakes>[1] = {}) {
  const t = createFakes(DISK, opts);
  return uploadEntries(t.state, t.files, entries, DEST, t.upload).then((paths) => ({ ...t, paths }));
}
const uploads = (t: { sent(route: string): unknown[] }) => t.sent("upload").sort();

describe("uploadEntries", () => {
  test("uploads files and folders three at a time, creates empty folders and shows the progress", async () => {
    const t = await run([osFile("n.ts"), osDir("d", [osFile("1"), osFile("2"), osFile("3"), osDir("none", [])])]);
    expect(uploads(t)).toEqual(["lib/d/1", "lib/d/2", "lib/d/3", "lib/n.ts"]);
    expect(t.sent("files.create")).toEqual([{ root: "p", path: "lib/d/none", kind: "dir" }]);
    expect(t.load.max).toBe(3);
    expect(t.toasts).toEqual([0, 1, 2, 3, 4].map((n) => `Adding files: ${n} of 4`).concat("-"));
    expect(t.paths).toEqual(["lib/n.ts", "lib/d"]);
    expect(t.records).toEqual([{ kind: "copy", project: "p", paths: ["lib/n.ts", "lib/d"] }]);
    expect(t.notices).toEqual(["Added 2 items"]);
    expect(t.asked).toEqual([]);
  });

  test("keep both takes a free name", async () => {
    const t = await run([osFile("a.ts")], { answers: [{ ok: true }] });
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toMatchObject({ message: '"A.ts" already exists in the destination.', cancel: "Skip" });
    expect(uploads(t)).toEqual(["lib/a copy.ts"]);
    expect(t.sent("files.delete")).toEqual([]);
  });

  test("replace deletes the entry on disk before the upload and names its unsaved changes", async () => {
    const t = await run([osFile("a.ts")], { answers: [{ ok: true, choice: "alt" }], dirty: ["lib/A.ts"] });
    expect(t.asked[0].message).toContain("1 open file has unsaved changes that will be lost.");
    expect(t.log.map(([name]) => name)).toEqual(["files.delete", "tabs.deleted", "changed", "upload", "changed"]);
    expect(t.sent("files.delete")).toEqual([{ root: "p", paths: ["lib/A.ts"] }]);
    expect(uploads(t)).toEqual(["lib/a.ts"]);
  });

  test("one answer can serve every conflict", async () => {
    const t = await run([osFile("a.ts"), osFile("new.ts"), osFile("b.ts")], { answers: [{ ok: false }, { ok: true }] });
    expect(t.asked).toHaveLength(2);
    expect(uploads(t)).toEqual(["lib/new.ts"]);
  });

  test("nothing is deleted when a folder cannot be read", async () => {
    const broken = { name: "bad", isFile: true, isDirectory: false, file: (_: unknown, fail: (e: Error) => void) => fail(new Error("gone")) };
    const t = await run([osFile("a.ts"), broken as unknown as FileSystemEntry], { answers: [{ ok: true, choice: "alt" }] });
    expect(t.log).toEqual([]);
    expect(t.errors).toEqual(["gone"]);
    expect(t.paths).toEqual([]);
  });

  test("failed files are counted and the others stay", async () => {
    const t = await run([osFile("1"), osFile("2"), osFile("3")], { failUploads: ["lib/1", "lib/3"] });
    expect(t.errors).toEqual(["2 files could not be added: disk full"]);
    expect(t.paths).toEqual(["lib/2"]);
    expect(t.notices).toEqual([]);
    expect(t.toasts.at(-1)).toBe("-");
  });
});
