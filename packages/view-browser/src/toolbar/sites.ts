export const KNOWLEDGE_SITES_MAX = 50;
export const FAVORITES_MAX = 500;

export function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** `location.origin` of an http(s) address, else undefined. */
export function originOf(url: string): string | undefined {
  if (!isHttp(url)) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Patterns are `scheme://host[:port]` with `*` as a wildcard. */
export function originMatches(pattern: string, origin: string): boolean {
  const body = pattern
    .split("*")
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}$`, "i").test(origin);
}

export function isLearned(list: readonly string[], origin: string): boolean {
  return list.some((p) => originMatches(p, origin));
}

/** Removes every entry matching the origin when checked, else appends the exact origin; undefined when the list is full. */
export function toggleSite(list: readonly string[], origin: string): string[] | undefined {
  if (isLearned(list, origin)) return list.filter((p) => !originMatches(p, origin));
  if (list.length >= KNOWLEDGE_SITES_MAX) return undefined;
  return [...list, origin];
}
