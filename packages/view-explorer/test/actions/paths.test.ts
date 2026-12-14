import { describe, expect, test } from "bun:test";
import { archiveStem, freeFolder, fullPath, osOf, outermost, parsePath } from "../../src/actions/paths";

describe("action paths", () => {
  test("a typed path splits on both separators and refuses empty and dot parts", () => {
    expect(parsePath("a.ts")).toBe("a.ts");
    expect(parsePath(" a \\ b/c.ts ")).toBe("a/b/c.ts");
    for (const bad of ["", " ", "/a", "a/", "a//b", ".", "a/../b"]) expect(parsePath(bad)).toBeUndefined();
  });

  test("the archive stem drops the last extension and a trailing .tar", () => {
    expect(archiveStem("a.zip")).toBe("a");
    expect(archiveStem("a.b.tar.gz")).toBe("a.b");
    expect(archiveStem("a.TAR")).toBe("a");
    expect(archiveStem("archive")).toBe("archive");
    expect(archiveStem(".zip")).toBe(".zip");
  });

  test("a free folder name folds case except on Linux", () => {
    expect(freeFolder("app", ["other"], "win")).toBe("app");
    expect(freeFolder("app", ["APP", "app copy"], "win")).toBe("app copy 2");
    expect(freeFolder("app", ["APP"], "linux")).toBe("app");
  });

  test("outermost drops duplicates and what sits inside another path", () => {
    expect(outermost(["a/b", "a", "ab", "a"])).toEqual(["a", "ab"]);
  });

  test("the full path uses the separator of the root", () => {
    expect(fullPath("C:\\p", "a/b.ts")).toBe("C:\\p\\a\\b.ts");
    expect(fullPath("C:/p/", "a")).toBe("C:\\p\\a");
    expect(fullPath("/home/p", "a/b")).toBe("/home/p/a/b");
    expect(fullPath("/home/p", "")).toBe("/home/p");
  });

  test("the OS comes from the user agent", () => {
    expect(osOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("win");
    expect(osOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(osOf("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  });
});
