export type GitCode = "M" | "T" | "A" | "D" | "R" | "C" | "U" | "?" | ".";
export type GitGroup = "staged" | "unstaged" | "untracked" | "conflict";

export interface GitFile {
  path: string;
  origPath?: string;
  index: GitCode;
  worktree: GitCode;
  group: GitGroup;
  added?: number;
  removed?: number;
}

export interface PorcelainStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  ignored?: string[];
}

function addEntry(files: GitFile[], xy: string, path: string, origPath?: string): void {
  const index = xy[0] as GitCode;
  const worktree = xy[1] as GitCode;
  const base = origPath ? { path, origPath } : { path };
  if (index !== ".") files.push({ ...base, index, worktree, group: "staged" });
  if (worktree !== ".") files.push({ ...base, index, worktree, group: "unstaged" });
}

/** Parses `git status --porcelain=v2 -z --branch` output; paths stay as git prints them (repo-relative). */
export function parsePorcelainV2(text: string): PorcelainStatus {
  const out: PorcelainStatus = { branch: "", ahead: 0, behind: 0, files: [] };
  const tokens = text.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!t) continue;
    if (t.startsWith("# ")) {
      const space = t.indexOf(" ", 2);
      const key = space < 0 ? t.slice(2) : t.slice(2, space);
      const value = space < 0 ? "" : t.slice(space + 1);
      if (key === "branch.head") out.branch = value;
      else if (key === "branch.upstream") out.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          out.ahead = Number(m[1]);
          out.behind = Number(m[2]);
        }
      }
    } else if (t[0] === "1") {
      const f = t.split(" ");
      addEntry(out.files, f[1]!, f.slice(8).join(" "));
    } else if (t[0] === "2") {
      const f = t.split(" ");
      addEntry(out.files, f[1]!, f.slice(9).join(" "), tokens[++i] ?? "");
    } else if (t[0] === "u") {
      out.files.push({ path: t.split(" ").slice(10).join(" "), index: "U", worktree: "U", group: "conflict" });
    } else if (t[0] === "?") {
      out.files.push({ path: t.slice(2), index: "?", worktree: "?", group: "untracked" });
    } else if (t[0] === "!") {
      (out.ignored ??= []).push(t.slice(2));
    }
  }
  return out;
}

/**
 * Parses `git check-attr -z diff -- <path>` output (`path NUL attr NUL value NUL`): `binary` when the `diff` attribute
 * is unset, `text` when it is set or names a driver, else undefined.
 */
export function parseDiffAttr(out: string): "binary" | "text" | undefined {
  const value = out.split("\0")[2];
  if (value === "unset") return "binary";
  if (value === "set" || (value && value !== "unspecified")) return "text";
  return undefined;
}

export type Counts = { added?: number; removed?: number };

/** Parses `git diff --numstat -z` output into counts by (new) path; binary files (`-\t-`) get no counts. */
export function parseNumstat(out: string): Map<string, Counts> {
  const map = new Map<string, Counts>();
  const tokens = out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!t) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(t);
    if (!m) continue;
    let path = m[3]!;
    if (path === "") {
      i++;
      path = tokens[++i] ?? "";
    }
    map.set(path, m[1] === "-" || m[2] === "-" ? {} : { added: Number(m[1]), removed: Number(m[2]) });
  }
  return map;
}

export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  date: string;
  refs?: string;
  subject: string;
}

/** Parses `git log -z --format=<LOG_FORMAT>` output. */
export function parseLog(text: string): GitCommit[] {
  return text
    .split("\0")
    .map((record) => record.replace(/^\n/, ""))
    .filter(Boolean)
    .map((record) => {
      const [hash = "", short = "", author = "", date = "", refs = "", ...subject] = record.split("\x1f");
      return { hash, short, author, date, subject: subject.join("\x1f"), ...(refs && { refs }) };
    });
}

export interface GitBranch {
  name: string;
  hash: string;
  remote: boolean;
}

/** Parses `for-each-ref --format=BRANCH_FORMAT`; symbolic refs (`origin/HEAD`) are left out. */
export function parseBranches(text: string): GitBranch[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [ref, name, hash, symref] = line.split("\t");
    return ref && name && hash && !symref ? [{ name, hash, remote: ref.startsWith("refs/remotes/") }] : [];
  });
}

/** True when the first 8 KiB hold a NUL byte. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8192);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}
