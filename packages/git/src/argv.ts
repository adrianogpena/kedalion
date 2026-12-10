export const QUICK_TIMEOUT_MS = 5_000;
export const SLOW_TIMEOUT_MS = 10_000;

/** Flags that keep a folder's own config from running programs while a diff or log is built. */
export const SAFE_DIFF = ["--no-ext-diff", "--no-textconv", "--no-show-signature"] as const;

/** `-c filter.<n>.clean=` and friends for every filter driver name. */
export function filterOverrides(names: Iterable<string>): string[] {
  return [...names].flatMap((n) => [
    "-c",
    `filter.${n}.clean=`,
    "-c",
    `filter.${n}.smudge=`,
    "-c",
    `filter.${n}.process=`,
    "-c",
    `filter.${n}.required=false`,
  ]);
}

/** Driver names from `git config --local --get-regexp '^filter\..*\.(clean|smudge|process)$'` (`key value` lines). */
export function filterNames(configOutput: string): string[] {
  const names = new Set<string>();
  for (const line of configOutput.split(/\r?\n/)) {
    const key = line.split(/\s/, 1)[0] ?? "";
    const m = /^filter\.(.+)\.(clean|smudge|process)$/i.exec(key);
    if (m) names.add(m[1]!);
  }
  return [...names];
}

export const FILTER_CONFIG_ARGS = ["config", "--local", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"] as const;

/** The prefix of every call; `-C` is the folder the call is about. */
export function baseArgs(cwd: string, filters: readonly string[] = []): string[] {
  return ["--no-optional-locks", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", ...filterOverrides(filters), "-C", cwd];
}

export function statusArgs(opts: { light?: boolean; ignored?: boolean; untracked?: boolean }): string[] {
  const untracked = opts.light || opts.untracked === false ? "no" : "all";
  return [
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    `--untracked-files=${untracked}`,
    ...(opts.ignored && !opts.light ? ["--ignored=matching"] : []),
    "--",
    ".",
  ];
}

export function numstatArgs(cached: boolean): string[] {
  return ["diff", ...(cached ? ["--cached"] : []), "--numstat", "-z", "-M", "--relative", "--no-ext-diff", "--no-textconv", "--", "."];
}

export const LOG_FORMAT = ["%H", "%h", "%an", "%aI", "%D", "%s"].join("%x1f");

export function logArgs(path: string, skip: number, limit: number): string[] {
  return ["log", "-z", ...SAFE_DIFF, `--format=${LOG_FORMAT}`, `--skip=${skip}`, `-n${limit}`, "--", path || "."];
}

export const BRANCH_FORMAT = "%(refname)%09%(refname:short)%09%(objectname)%09%(symref)";

export const branchesArgs = (): string[] => [
  "for-each-ref",
  "--sort=-committerdate",
  "--count=200",
  `--format=${BRANCH_FORMAT}`,
  "refs/heads",
  "refs/remotes",
];

export const showArgs = (rev: string): string[] => ["show", ...SAFE_DIFF, rev];
