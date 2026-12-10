import { expect, test } from "bun:test";
import { filterNames } from "../src/argv";
import { parseBranches, parseDiffAttr, parseLog, parseNumstat, parsePorcelainV2 } from "../src/parse";

const H = "1111111111111111111111111111111111111111";
const rec = (...t: string[]) => t.join("\0") + "\0";

test("ordinary records: staged and unstaged entries of one file", () => {
  const out = parsePorcelainV2(
    rec(
      "# branch.oid abc",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -3",
      `1 M. N... 100644 100644 100644 ${H} ${H} src/a.ts`,
      `1 .M N... 100644 100644 100644 ${H} ${H} src/b file.ts`,
      `1 MM N... 100644 100644 100644 ${H} ${H} c.ts`,
    ),
  );
  expect(out).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 3 });
  expect(out.files.map((f) => `${f.group}:${f.path}`)).toEqual(["staged:src/a.ts", "unstaged:src/b file.ts", "staged:c.ts", "unstaged:c.ts"]);
});

test("rename takes the original path from the next NUL token", () => {
  const out = parsePorcelainV2(rec(`2 R. N... 100644 100644 100644 ${H} ${H} R100 new name.ts`, "old.ts", "# branch.head x"));
  expect(out.files).toEqual([{ path: "new name.ts", origPath: "old.ts", index: "R", worktree: ".", group: "staged" }]);
  expect(out.branch).toBe("x");
});

test("unmerged records form the conflict group", () => {
  const out = parsePorcelainV2(rec(`u UU N... 100644 100644 100644 100644 ${H} ${H} ${H} both.ts`));
  expect(out.files).toEqual([{ path: "both.ts", index: "U", worktree: "U", group: "conflict" }]);
});

test("untracked and ignored records", () => {
  const out = parsePorcelainV2(rec("? new.txt", "! build/", "! dist/x.js"));
  expect(out.files).toEqual([{ path: "new.txt", index: "?", worktree: "?", group: "untracked" }]);
  expect(out.ignored).toEqual(["build/", "dist/x.js"]);
});

test("detached HEAD and no upstream", () => {
  const out = parsePorcelainV2(rec("# branch.oid abc", "# branch.head (detached)"));
  expect(out).toEqual({ branch: "(detached)", ahead: 0, behind: 0, files: [] });
});

test("numstat, diff attr, log, branches, filter names", () => {
  const n = parseNumstat("3\t1\ta.ts\0-\t-\timg.png\0" + "2\t2\t\0old.ts\0new.ts\0");
  expect(n.get("a.ts")).toEqual({ added: 3, removed: 1 });
  expect(n.get("img.png")).toEqual({});
  expect(n.get("new.ts")).toEqual({ added: 2, removed: 2 });
  expect(parseDiffAttr("f\0diff\0unset\0")).toBe("binary");
  expect(parseDiffAttr("f\0diff\0set\0")).toBe("text");
  expect(parseDiffAttr("f\0diff\0unspecified\0")).toBeUndefined();
  const log = parseLog(["h1", "h", "An", "2026-01-01T00:00:00Z", "HEAD -> main", "fix: a"].join("\x1f") + "\0\n" + ["h2", "h", "B", "d", "", "s"].join("\x1f") + "\0");
  expect(log).toEqual([
    { hash: "h1", short: "h", author: "An", date: "2026-01-01T00:00:00Z", refs: "HEAD -> main", subject: "fix: a" },
    { hash: "h2", short: "h", author: "B", date: "d", subject: "s" },
  ]);
  const b = parseBranches(["refs/heads/main\tmain\taaa\t", "refs/remotes/origin/main\torigin/main\tbbb\t", "refs/remotes/origin/HEAD\torigin\tccc\trefs/remotes/origin/main"].join("\n"));
  expect(b).toEqual([
    { name: "main", hash: "aaa", remote: false },
    { name: "origin/main", hash: "bbb", remote: true },
  ]);
  expect(filterNames("filter.lfs.clean git-lfs clean -- %f\nfilter.lfs.smudge git-lfs smudge\nfilter.x.process y")).toEqual(["lfs", "x"]);
});
