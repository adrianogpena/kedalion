import { AppError } from "@kedalion/contract";

/** Spec code `forbidden` (not in BrowserErrorCode, so built directly). */
export const forbidden = (message: string): AppError => new AppError("forbidden", "forbidden", message);

const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** `scheme://host[:port]` with `*` as a wildcard, matched against `location.origin` (case-insensitive). */
export function matchSite(pattern: string, origin: string): boolean {
  const re = new RegExp(`^${pattern.trim().split("*").map(escapeRe).join(".*")}$`, "i");
  return re.test(origin);
}

export function originAllowed(sites: readonly string[], origin: string): boolean {
  return sites.some((p) => matchSite(p, origin));
}

/** The origin of an http(s) page URL; undefined for about:blank, file: and anything else. */
export function pageOrigin(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The refusal of a `set` on an origin that is not on `browser.knowledgeSites` (notes, targets and extractors alike). */
export function assertLearningAllowed(sites: readonly string[], origin: string): void {
  if (!isProfileKey(origin) && !originAllowed(sites, origin)) {
    throw forbidden(
      `Site knowledge is off for ${origin}. Ask the user, or call browser_notes action=allow if the user asked you to learn this site.`,
    );
  }
}

/** A named group of URL prefixes that share one set of notes, targets and extractors. */
export interface SiteProfile {
  name: string;
  members: string[];
}

export const PROFILE_PREFIX = "profile:";
export const PROFILE_NAME_MAX = 40;
export const PROFILE_MEMBERS_MAX = 20;

export const profileKey = (name: string): string => `${PROFILE_PREFIX}${name}`;
export const isProfileKey = (key: string): boolean => key.startsWith(PROFILE_PREFIX);

/** One setting line `Name = prefix prefix ...` (prefixes are http(s) URLs, separated by spaces); undefined when malformed. */
export function parseProfileLine(line: string): SiteProfile | undefined {
  const i = line.indexOf("=");
  if (i < 1) return undefined;
  const name = line.slice(0, i).trim();
  const members = line
    .slice(i + 1)
    .split(/\s+/)
    .filter((m) => /^https?:\/\/\S+$/i.test(m));
  if (!name || name.length > PROFILE_NAME_MAX || !members.length) return undefined;
  return { name, members: members.slice(0, PROFILE_MEMBERS_MAX) };
}

export const profileLine = (p: SiteProfile): string => `${p.name} = ${p.members.join(" ")}`;

export function parseProfiles(lines: readonly string[] | undefined): SiteProfile[] {
  return (lines ?? []).map(parseProfileLine).filter((p): p is SiteProfile => p !== undefined);
}

/** Prefix match on scheme, host and path: `http://h/app/` covers `http://h/app/x` but not `http://h/apple`. */
export function memberMatches(member: string, url: string): boolean {
  const m = member.trim().toLowerCase();
  const u = url.toLowerCase();
  if (!u.startsWith(m)) return false;
  if (m.endsWith("/")) return true;
  const next = u.charAt(m.length);
  return next === "" || next === "/" || next === "?" || next === "#";
}

export function profileFor(profiles: readonly SiteProfile[], url: string): SiteProfile | undefined {
  return profiles.find((p) => p.members.some((m) => memberMatches(m, url)));
}

/** The key knowledge is stored under: `profile:<name>` for a page of a profile member, else the page origin; any other text unchanged. */
export function resolveKey(profiles: readonly SiteProfile[], input: string): string {
  if (isProfileKey(input)) return input;
  const p = profileFor(profiles, input);
  if (p) return profileKey(p.name);
  return pageOrigin(input) ?? input;
}
