/** Path and name rules of the tree actions (explorer.md L127, L152, L287). Paths are project-relative and `/`-separated. */
export type Os = "win" | "mac" | "linux";

export function osOf(agent: string = globalThis.navigator?.userAgent ?? ""): Os {
  return /Windows/i.test(agent) ? "win" : /Mac/i.test(agent) ? "mac" : "linux";
}

export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
export const isUnder = (path: string, dir: string): boolean => path === dir || dir === "" || path.startsWith(`${dir}/`);

/** Without duplicates and without paths inside another one. */
export function outermost(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)];
  return unique.filter((p) => !unique.some((q) => q !== p && isUnder(p, q)));
}

/** A typed name or relative path, split on `/` and `\`; undefined when a part is empty, `.` or `..`. */
export function parsePath(value: string): string | undefined {
  const parts = value.split(/[\\/]/).map((p) => p.trim());
  return parts.some((p) => !p || p === "." || p === "..") ? undefined : parts.join("/");
}

/** The archive name without its last extension and a trailing `.tar`. */
export const archiveStem = (name: string): string => name.replace(/(.)\.[^.]+$/, "$1").replace(/(.)\.tar$/i, "$1");

/** `name`, or the first free `name copy`, `name copy 2`, ... for a folder. */
export function freeFolder(name: string, taken: readonly string[], os: Os): string {
  const fold = (n: string): string => (os === "linux" ? n : n.toLowerCase());
  const used = new Set(taken.map(fold));
  let free = name;
  for (let n = 1; used.has(fold(free)); n++) free = `${name} copy${n > 1 ? ` ${n}` : ""}`;
  return free;
}

/** The absolute path of `path` in the project at `root`, with the separator `root` uses. */
export function fullPath(root: string, path: string): string {
  const sep = /^[a-z]:|\\/i.test(root) ? "\\" : "/";
  const base = sep === "\\" ? root.replaceAll("/", "\\") : root;
  return path ? `${base.replace(/[\\/]+$/, "")}${sep}${path.replaceAll("/", sep)}` : base;
}
