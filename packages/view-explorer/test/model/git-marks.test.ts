import type { GitFile } from "@kedalion/contract/explorer";
import { describe, expect, test } from "bun:test";
import { isIgnored, marksOf } from "../../src/model/git-marks";

const file = (path: string, group: GitFile["group"], index: GitFile["index"] = ".", worktree: GitFile["worktree"] = "."): GitFile => ({ path, group, index, worktree });

describe("marksOf", () => {
  test("letters, tones and the strongest tone per folder", () => {
    const m = marksOf({
      files: [file("a/b/new", "untracked", "?", "?"), file("a/c", "staged", "A"), file("a/c", "unstaged", "A", "M"), file("a/b/x", "conflict", "U", "U"), file("d", "unstaged", ".", "D")],
    });
    expect(m.files.get("a/b/new")).toEqual({ letter: "U", tone: "ok" });
    expect(m.files.get("a/c")).toEqual({ letter: "M", tone: "warn" });
    expect(m.files.get("a/b/x")).toEqual({ letter: "C", tone: "err" });
    expect(m.files.get("d")).toEqual({ letter: "D", tone: "err" });
    expect([...m.folders].sort()).toEqual([["a", "err"], ["a/b", "err"]]);
  });

  test("an ignored folder covers its subtree", () => {
    const m = marksOf({ files: [], ignored: ["dist/", "x.log"] });
    expect(isIgnored(m, "dist/a/b")).toBe(true);
    expect(isIgnored(m, "x.log")).toBe(true);
    expect(isIgnored(m, "distx")).toBe(false);
  });

  test("the key ignores order", () => {
    const a = file("a", "unstaged", ".", "M");
    const b = file("b", "staged", "A");
    expect(marksOf({ files: [a, b] }).key).toBe(marksOf({ files: [b, a] }).key);
    expect(marksOf({ files: [a] }).key).not.toBe(marksOf({ files: [b] }).key);
  });
});
