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
  if (!originAllowed(sites, origin)) {
    throw forbidden(
      `Site knowledge is off for ${origin}. Ask the user, or call browser_notes action=allow if the user asked you to learn this site.`,
    );
  }
}
