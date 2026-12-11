/** Tags removed from rendered Markdown (explorer spec, "Rendered view"). */
export const FORBIDDEN_TAGS = ["style", "iframe", "form", "object", "embed", "video", "audio", "source", "track", "picture", "input", "button"] as const;

/** Attributes removed from rendered Markdown. */
export const FORBIDDEN_ATTRS = ["style", "ping", "download", "formaction", "background", "id", "name"] as const;

export type LinkKind = "anchor" | "external" | "file";

const SCHEME = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

/** `#x` scrolls, `http(s)` goes to the link router, a relative path opens a project file; every other scheme loses its href (null). */
export function linkKind(href: string): LinkKind | null {
  const h = href.trim();
  if (!h) return null;
  if (h.startsWith("#")) return "anchor";
  if (/^https?:/i.test(h)) return "external";
  if (SCHEME.test(h) || h.startsWith("\\")) return null;
  return "file";
}

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i;

export type ImageSource = { kind: "data"; src: string } | { kind: "project"; path: string } | { kind: "blocked" };

/** Images: only a safe data URI or a project-relative path; everything else (remote, file:, svg data, ...) is blocked. */
export function imageSource(src: string): ImageSource {
  const s = src.trim();
  if (SAFE_DATA_IMAGE.test(s)) return { kind: "data", src: s };
  if (!s || SCHEME.test(s) || s.startsWith("\\")) return { kind: "blocked" };
  let path = s.split(/[?#]/)[0]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  return path ? { kind: "project", path } : { kind: "blocked" };
}
