/**
 * The project path a relative link or image points at, from the file that holds it: `/` is the project
 * root. Null when `..` goes above the root or nothing is left. `target` is already URL-decoded.
 */
export function resolveProjectPath(filePath: string, target: string): string | null {
  const parts = target.startsWith("/") ? [] : filePath.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") parts.push(segment);
    else if (!parts.length) return null;
    else parts.pop();
  }
  return parts.length ? parts.join("/") : null;
}

/** The path part of a link's `href`, decoded. */
export function linkPath(href: string): string {
  const path = href.trim().split(/[?#]/)[0]!;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
