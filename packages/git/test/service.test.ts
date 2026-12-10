import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Batch } from "@kedalion/files";
import { createGitService, type GitDeps } from "../src/service";

type Res = { code: number | null; stdout?: string; stderr?: string; timedOut?: boolean };
type Call = { args: string[]; timeout?: number };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sub = (args: string[]) => args[args.indexOf("-C") + 2]!;
const H = "2".repeat(40);

function setup(opts: { respond?: (sub: string, args: string[]) => Res | undefined; rooted?: boolean; prefix?: string } = {}) {
  const base = mkdtempSync(join(tmpdir(), "kd-git-"));
  dirs.push(base);
  const top = join(base, "repo");
  const gitDir = join(top, ".git");
  mkdirSync(gitDir, { recursive: true });
  const calls: Call[] = [];
  let listener: ((b: Batch) => void) | undefined;
  const handles = { acquired: 0, released: 0 };
  const rooted = opts.rooted ?? true;
  const files: GitDeps["files"] = {
    rootOfPath: (p) => (rooted && p.replace(/\//g, "\\").toLowerCase().startsWith(top.toLowerCase()) ? { id: "p1", path: top } : undefined),
    watch: {
      acquire: () => {
        handles.acquired++;
        return () => void handles.released++;
      },
      onBatch: (cb) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      },
      running: () => rooted,
      reconcileNow: async () => {},
      noteListed: () => {},
    },
  };
  const run: GitDeps["run"] = async (_cmd, args, o) => {
    calls.push({ args: [...(args ?? [])], timeout: o?.timeout });
    const s = sub([...(args ?? [])]);
    const custom = opts.respond?.(s, [...(args ?? [])]);
    const r: Res =
      custom ??
      (s === "rev-parse"
        ? { code: 0, stdout: `${top.replace(/\\/g, "/")}\n${opts.prefix ?? ""}\n${gitDir}\n` }
        : s === "status"
          ? { code: 0, stdout: "# branch.head main\0# branch.ab +1 -0\0" + `1 .M N... 100644 100644 100644 ${H} ${H} a.ts\0` }
          : { code: s === "config" ? 1 : 0, stdout: "" });
    return { code: r.code, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: !!r.timedOut, capped: false, aborted: false };
  };
  const git = createGitService({ run, files });
  return { git, calls, top, gitDir, handles, emit: (b: Batch) => listener?.(b), hasListener: () => !!listener };
}

const statusCalls = (c: Call[]) => c.filter((x) => sub(x.args) === "status");

test("every call carries the quoted flags, and the status argv matches the spec", async () => {
  const t = setup();
  await t.git.status({ cwd: t.top, ignored: true });
  for (const c of t.calls) {
    expect(c.args.slice(0, 5)).toEqual(["--no-optional-locks", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false"]);
    expect(c.args).toContain("-C");
  }
  const st = statusCalls(t.calls)[0]!;
  expect(st.args.slice(st.args.indexOf("status"))).toEqual(["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignored=matching", "--", "."]);
  expect(st.timeout).toBe(10_000);
  const diff = t.calls.find((c) => sub(c.args) === "diff")!;
  expect(diff.args).toContain("--no-ext-diff");
  expect(diff.args).toContain("--no-textconv");
  expect(diff.timeout).toBe(10_000);
  expect(t.calls.find((c) => sub(c.args) === "rev-parse")!.timeout).toBe(5_000);
});

test("light status: no untracked, no ignored, dirty counts entries", async () => {
  const t = setup({
    respond: (s) =>
      s === "status" ? { code: 0, stdout: `# branch.head dev\0# branch.upstream o/dev\0# branch.ab +0 -4\x001 M. N... 1 1 1 ${H} ${H} a\x001 .M N... 1 1 1 ${H} ${H} b\0` } : undefined,
  });
  const r = await t.git.status({ cwd: t.top, light: true, ignored: true });
  expect(r).toEqual({ branch: "dev", upstream: "o/dev", ahead: 0, behind: 4, dirty: 2 });
  const st = statusCalls(t.calls)[0]!;
  expect(st.args).toContain("--untracked-files=no");
  expect(st.args.some((a) => a.startsWith("--ignored"))).toBe(false);
  expect(t.calls.some((c) => sub(c.args) === "diff")).toBe(false);
});

test("filter drivers of the folder's own config are blanked", async () => {
  const t = setup({ respond: (s) => (s === "config" ? { code: 0, stdout: "filter.lfs.clean x\nfilter.lfs.smudge y\n" } : undefined) });
  await t.git.status({ cwd: t.top });
  const cfg = t.calls.find((c) => sub(c.args) === "config")!;
  expect(cfg.args.slice(cfg.args.indexOf("config"))).toEqual(["config", "--local", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"]);
  const st = statusCalls(t.calls)[0]!.args;
  for (const k of ["clean", "smudge", "process"]) expect(st).toContain(`filter.lfs.${k}=`);
  expect(st).toContain("filter.lfs.required=false");
});

test("status strips the prefix, splits staged and unstaged, reads inProgress", async () => {
  const t = setup({
    prefix: "pkg/",
    respond: (s) =>
      s === "status"
        ? { code: 0, stdout: `# branch.head main\x001 MM N... 1 1 1 ${H} ${H} pkg/a.ts\x002 R. N... 1 1 1 ${H} ${H} R100 pkg/n.ts\0pkg/o.ts\0! pkg/out/\0` }
        : s === "diff"
          ? { code: 0, stdout: "4\t1\ta.ts\0" }
          : undefined,
  });
  writeFileSync(join(t.gitDir, "MERGE_HEAD"), "x");
  const r = await t.git.status({ cwd: t.top, ignored: true });
  expect(r.files.map((f) => `${f.group}:${f.path}`)).toEqual(["staged:a.ts", "unstaged:a.ts", "staged:n.ts"]);
  expect(r.files[0]).toMatchObject({ added: 4, removed: 1 });
  expect(r.files[2]!.origPath).toBe("o.ts");
  expect(r.inProgress).toBe("merge");
  expect(r.ignored).toEqual(["out/"]);
});

test("untracked files are counted by newlines", async () => {
  const t = setup({ respond: (s) => (s === "status" ? { code: 0, stdout: "# branch.head m\0? n.txt\0? bin.dat\0" } : undefined) });
  writeFileSync(join(t.top, "n.txt"), "a\nb\nc");
  writeFileSync(join(t.top, "bin.dat"), Buffer.from([1, 0, 2]));
  const r = await t.git.status({ cwd: t.top });
  expect(r.files.find((f) => f.path === "n.txt")).toMatchObject({ added: 3, removed: 0 });
  expect(r.files.find((f) => f.path === "bin.dat")!.added).toBeUndefined();
});

test("cache hit, then invalidated by a batch of that root", async () => {
  const t = setup();
  await t.git.status({ cwd: t.top });
  await t.git.status({ cwd: t.top });
  expect(statusCalls(t.calls)).toHaveLength(1);
  expect(t.handles.acquired).toBe(1);
  t.emit({ project: "other", changes: [] });
  await t.git.status({ cwd: t.top });
  expect(statusCalls(t.calls)).toHaveLength(1);
  t.emit({ project: "p1", changes: [{ path: ".git/index", kind: "changed" }] });
  await t.git.status({ cwd: t.top });
  expect(statusCalls(t.calls)).toHaveLength(2);
  expect(t.handles.acquired).toBe(1);
  t.git.stop();
  expect(t.handles.released).toBe(1);
  expect(t.hasListener()).toBe(false);
});

test("a repo outside every root runs git directly each time", async () => {
  const t = setup({ rooted: false });
  await t.git.status({ cwd: t.top });
  await t.git.status({ cwd: t.top });
  expect(statusCalls(t.calls)).toHaveLength(2);
  expect(t.handles.acquired).toBe(0);
  expect(t.hasListener()).toBe(false);
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string; message?: string }).code;
  }
  return "none";
};

test("error mapping", async () => {
  const fail = (stderr: string) => setup({ respond: (s) => (s === "rev-parse" ? { code: 128, stderr } : undefined) });
  expect(await code(fail("fatal: not a git repository (or any of the parent directories): .git\n").git.status({ cwd: "x" }))).toBe("notARepo");
  expect(await code(fail("fatal: detected dubious ownership in repository at 'C:/x'\n").git.status({ cwd: "x" }))).toBe("gitDubiousOwnership");
  const failed = fail("fatal: " + "x".repeat(400));
  const e = (await failed.git.status({ cwd: "x" }).catch((err: Error) => err)) as Error & { code: string };
  expect(e.code).toBe("gitFailed");
  expect(e.message).toBe("x".repeat(300));
  expect(((await fail("").git.status({ cwd: "x" }).catch((err: Error) => err)) as Error).message).toBe("Git failed.");

  const slow = setup({ respond: (s) => (s === "rev-parse" ? { code: null, timedOut: true } : undefined) });
  const te = (await slow.git.status({ cwd: "x" }).catch((err) => err)) as { code: string; kind: string; message: string };
  expect([te.code, te.kind, te.message]).toEqual(["gitTimeout", "internal", "Git took too long to answer."]);

  const missing = createGitService({
    run: async () => {
      throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    },
    files: { rootOfPath: () => undefined, watch: { running: () => false } } as unknown as GitDeps["files"],
  });
  const me = (await missing.status({ cwd: "x" }).catch((err) => err)) as { code: string; kind: string; message: string };
  expect([me.code, me.kind, me.message]).toEqual(["gitMissing", "internal", "Git was not found on PATH."]);
});

test("commit hashes are validated before git runs", async () => {
  const t = setup();
  for (const commit of [undefined, "", "xyz1234", "abc12", "ABCDEF1", "a".repeat(41), "abc1234; rm"]) {
    expect(await code(t.git.file({ cwd: t.top, path: "a.ts", from: "commit", commit }))).toBe("badRequest");
    expect(await code(t.git.file({ cwd: t.top, path: "a.ts", from: "parent", commit }))).toBe("badRequest");
  }
  expect(t.calls).toHaveLength(0);
  expect(await code(t.git.file({ cwd: t.top, path: "a.ts", from: "nope" as "head" }))).toBe("badRequest");
});

test("file kinds and revisions", async () => {
  const content: Record<string, Res> = {};
  const t = setup({
    prefix: "pkg/",
    respond: (s, args) => {
      const rev = args.at(-1)!;
      if (s === "cat-file") return content[rev]?.stderr ? { code: 128, stderr: content[rev]!.stderr } : { code: 0, stdout: `${content[rev]?.stdout?.length ?? 0}\n` };
      if (s === "check-attr") return { code: 0, stdout: `f\0diff\0${args.at(-1)!.endsWith("img.dat") ? "unset" : "unspecified"}\0` };
      if (s === "show") return { code: 0, stdout: content[rev]?.stdout ?? "" };
      return undefined;
    },
  });
  const ask = (path: string, from: "head" | "index" | "commit" | "parent", commit?: string) => t.git.file({ cwd: t.top, path, from, commit });
  content["HEAD:pkg/a.ts"] = { code: 0, stdout: "hello" };
  expect(await ask("a.ts", "head")).toEqual({ text: "hello" });
  content[":pkg/i.ts"] = { code: 0, stdout: "idx" };
  expect(await ask("i.ts", "index")).toEqual({ text: "idx" });
  content["abc1234:pkg/a.ts"] = { code: 0, stdout: "old" };
  expect(await ask("a.ts", "commit", "abc1234")).toEqual({ text: "old" });
  content["abc1234^:pkg/a.ts"] = { code: 0, stdout: "older" };
  expect(await ask("a.ts", "parent", "abc1234")).toEqual({ text: "older" });
  content["HEAD:pkg/gone.ts"] = { code: 128, stderr: "fatal: path 'pkg/gone.ts' does not exist in 'HEAD'" };
  expect(await ask("gone.ts", "head")).toEqual({ missing: true });
  content["HEAD:pkg/big.ts"] = { code: 0, stdout: "x".repeat(2_000_001) };
  expect(await ask("big.ts", "head")).toEqual({ tooLarge: true });
  content["HEAD:pkg/nul.bin"] = { code: 0, stdout: "ab\0cd" };
  expect(await ask("nul.bin", "head")).toEqual({ binary: true });
  content["HEAD:pkg/img.dat"] = { code: 0, stdout: "text" };
  expect(await ask("img.dat", "head")).toEqual({ binary: true });
  const show = t.calls.find((c) => sub(c.args) === "show")!;
  expect(show.args).toEqual(expect.arrayContaining(["--no-ext-diff", "--no-textconv", "--no-show-signature"]));
});

test("log: defaults, clamps, empty repo; branches: head and remote flag", async () => {
  const entry = ["h".repeat(40), "hhhhhhh", "An", "2026-01-01T00:00:00+00:00", "", "subject"].join("\x1f") + "\0";
  let empty = false;
  const t = setup({
    respond: (s) => {
      if (s === "log") return empty ? { code: 128, stderr: "fatal: your current branch 'main' does not have any commits yet" } : { code: 0, stdout: entry };
      if (s === "for-each-ref") return { code: 0, stdout: "refs/heads/main\tmain\taaa\t\nrefs/remotes/origin/main\torigin/main\tbbb\t\n" };
      if (s === "branch") return { code: 0, stdout: "main\n" };
      return undefined;
    },
  });
  expect(await t.git.log({ cwd: t.top, path: "a.ts" })).toHaveLength(1);
  const arg = (n: number) => t.calls.filter((c) => sub(c.args) === "log")[n]!.args;
  expect(arg(0)).toEqual(expect.arrayContaining(["--skip=0", "-n50", "--no-show-signature", "--no-ext-diff", "--no-textconv"]));
  expect(arg(0).slice(-2)).toEqual(["--", "a.ts"]);
  await t.git.log({ cwd: t.top, limit: 9999, skip: 5 });
  expect(arg(1)).toEqual(expect.arrayContaining(["--skip=5", "-n200"]));
  empty = true;
  expect(await t.git.log({ cwd: t.top })).toEqual([]);
  expect(await t.git.branches({ cwd: t.top })).toEqual({
    head: "main",
    branches: [
      { name: "main", hash: "aaa", remote: false },
      { name: "origin/main", hash: "bbb", remote: true },
    ],
  });
  const fe = t.calls.find((c) => sub(c.args) === "for-each-ref")!.args;
  expect(fe).toEqual(expect.arrayContaining(["--sort=-committerdate", "--count=200", "refs/heads", "refs/remotes"]));
});
