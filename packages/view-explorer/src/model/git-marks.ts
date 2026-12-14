/** Git marks of a tree (explorer.md L281). */
import type { GitFile, GitStatus } from "@kedalion/contract/explorer";

export type GitTone = "ok" | "warn" | "err";
export interface GitMark {
  letter: string;
  tone: GitTone;
}
export interface GitMarks {
  files: Map<string, GitMark>;
  /** The strongest tone below each folder; the badge is a dot. */
  folders: Map<string, GitTone>;
  /** Ignored paths without the trailing `/`. */
  ignored: Set<string>;
  /** Equal for equal marks. */
  key: string;
}

const RANK: Record<GitTone, number> = { ok: 0, warn: 1, err: 2 };

function markFor(file: GitFile): GitMark {
  if (file.group === "conflict") return { letter: "C", tone: "err" };
  if (file.group === "untracked") return { letter: "U", tone: "ok" };
  const letter = file.group === "staged" ? file.index : file.worktree;
  return { letter, tone: letter === "A" ? "ok" : letter === "D" ? "err" : "warn" };
}

export function marksOf(status: Pick<GitStatus, "files" | "ignored">): GitMarks {
  const files = new Map<string, GitMark>();
  const folders = new Map<string, GitTone>();
  for (const file of status.files) {
    const mark = markFor(file);
    const had = files.get(file.path);
    if (!had || (had.letter !== "C" && (mark.letter === "C" || RANK[mark.tone] > RANK[had.tone]))) files.set(file.path, mark);
    for (let at = file.path.lastIndexOf("/"); at > 0; at = file.path.lastIndexOf("/", at - 1)) {
      const dir = file.path.slice(0, at);
      const tone = folders.get(dir);
      if (!tone || RANK[mark.tone] > RANK[tone]) folders.set(dir, mark.tone);
    }
  }
  const ignored = new Set((status.ignored ?? []).map((p) => p.replace(/\/$/, "")));
  const key = JSON.stringify([[...files].map(([p, m]) => `${m.letter}${m.tone} ${p}`).sort(), [...ignored].sort()]);
  return { files, folders, ignored, key };
}

/** The path or a folder above it is ignored. */
export function isIgnored(marks: GitMarks, path: string): boolean {
  for (let p = path; p; p = p.slice(0, Math.max(0, p.lastIndexOf("/")))) if (marks.ignored.has(p)) return true;
  return false;
}
