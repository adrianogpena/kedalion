import { resolve } from "node:path";
import type { LaunchLookup } from "@kedalion/contract/data-store";

export interface ProjectPath {
  id: string;
  path: string;
}

const norm = (p: string, ci: boolean) => {
  const r = resolve(p).split("\\").join("/").replace(/\/+$/, "");
  return ci ? r.toLowerCase() : r;
};

/** True when `child` is `parent` or inside it. */
export function containsPath(parent: string, child: string, caseInsensitive: boolean): boolean {
  const a = norm(parent, caseInsensitive);
  const b = norm(child, caseInsensitive);
  return a === b || b.startsWith(`${a}/`);
}

/** The id of the project with the longest path containing `cwd`; null for none. */
export function projectForCwd(cwd: string, projects: ProjectPath[], caseInsensitive = process.platform === "win32"): string | null {
  let best: ProjectPath | undefined;
  for (const p of projects) {
    if (!containsPath(p.path, cwd, caseInsensitive)) continue;
    if (!best || norm(p.path, caseInsensitive).length > norm(best.path, caseInsensitive).length) best = p;
  }
  return best?.id ?? null;
}

export interface CallerDeps {
  launches(): LaunchLookup | undefined;
  /** Core projects, read per call. */
  projects(): ProjectPath[];
}

/** Launch cwd -> core project; null without launches (until P2b), an unknown launch or `anonymous`. */
export function resolveCallerProject(launchId: string, deps: CallerDeps): string | null {
  if (!launchId || launchId === "anonymous") return null;
  const cwd = deps.launches()?.cwdOf(launchId);
  if (!cwd) return null;
  return projectForCwd(cwd, deps.projects());
}

export const createCallerResolver = (deps: CallerDeps) => (launchId: string) => resolveCallerProject(launchId, deps);
