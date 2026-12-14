/** Where a path of the terminal is in the projects. */
import type { Project } from "@kedalion/contract/explorer";
import type { FileRef } from "../types";

const slashed = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * The file or folder of an absolute path, in the deepest project that holds it. A folder comes with a trailing
 * slash. Windows paths match in any letter case.
 */
export function locatePath(abs: string, projects: readonly Project[]): { ref: FileRef; folder: boolean } | undefined {
  const path = slashed(abs);
  const fold = (s: string) => (/^([a-zA-Z]:|\/\/)/.test(s) ? s.toLowerCase() : s);
  let found: { project: Project; root: string } | undefined;
  for (const project of projects) {
    const root = slashed(project.path);
    if (fold(path) !== fold(root) && !fold(path).startsWith(`${fold(root)}/`)) continue;
    if (!found || root.length > found.root.length) found = { project, root };
  }
  if (!found) return undefined;
  return { ref: { project: found.project.id, path: path.slice(found.root.length + 1) }, folder: /[\\/]$/.test(abs) };
}
