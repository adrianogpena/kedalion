import { existsSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { browserError } from "../../ext/g1";

const HOST_LIKE = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#]\S*)?$/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const KNOWN_SCHEMES = new Set(["http", "https", "file", "about", "data", "javascript", "view-source", "blob", "ftp", "chrome", "edge"]);
const DRIVE_PATH = /^([a-zA-Z]):[\\/](.*)$/s;
const FILE_EXTENSIONS = new Set([".html", ".htm", ".xhtml", ".svg", ".txt", ".json", ".xml", ".png", ".jpg", ".jpeg", ".gif", ".webp"]);

const encodePath = (rest: string): string =>
  rest
    .split(/[\\/]/)
    .map((seg) => encodeURIComponent(seg))
    .join("/");

/** `file:///C:/dir/a.html` from `C:\dir\a.html` or `C:/dir/a.html`. */
function driveToFileUrl(drive: string, rest: string): string {
  return `file:///${drive}:/${encodePath(rest)}`;
}

function onlyWebMessage(allowFile: boolean): string {
  return allowFile ? "only http, https, file and about:blank addresses are allowed" : "only http(s) addresses are allowed";
}

/**
 * Turns the text of a tool `url` into an address the browser may open. Throws `invalid_url`.
 * `allowFile`: browser_open and browser_navigate goto accept local files; the others do not.
 */
export function normaliseAddress(input: string, opts: { allowFile: boolean }): string {
  const text = input.trim();
  const { allowFile } = opts;
  const notAddress = () => browserError("invalid_url", `"${text}" is not an address; pass an http(s) URL or a host name`);
  if (text === "") throw notAddress();

  if (/^\\\\/.test(text)) throw browserError("invalid_url", allowFile ? "Only local file addresses are allowed" : onlyWebMessage(false));
  const drive = DRIVE_PATH.exec(text);
  if (drive) {
    if (!allowFile) throw browserError("invalid_url", onlyWebMessage(false));
    return driveToFileUrl(drive[1]!, drive[2]!);
  }
  if (process.platform !== "win32" && text.startsWith("/")) {
    let isFile = false;
    try {
      isFile = existsSync(text) && statSync(text).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) {
      if (!allowFile) throw browserError("invalid_url", onlyWebMessage(false));
      return `file://${text.split("/").map((seg) => encodeURIComponent(seg)).join("/")}`;
    }
  }

  if (!/\s/.test(text) && HOST_LIKE.test(text)) {
    return `${LOCAL_HOST.test(text) ? "http" : "https"}://${text}`;
  }

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(text)?.[1]?.toLowerCase();
  const hasScheme = scheme !== undefined && (KNOWN_SCHEMES.has(scheme) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text));
  if (!hasScheme) throw notAddress();

  if (scheme === "about") {
    if (text.toLowerCase() === "about:blank") return "about:blank";
    throw browserError("invalid_url", onlyWebMessage(allowFile));
  }
  if (scheme === "file") {
    if (!allowFile) throw browserError("invalid_url", onlyWebMessage(false));
    if (/^file:\/\/(?!\/)/i.test(text)) throw browserError("invalid_url", "Only local file addresses are allowed");
    let u: URL;
    try {
      u = new URL(text);
    } catch {
      throw browserError("invalid_url", `Invalid address: ${text}`);
    }
    if (u.host !== "") throw browserError("invalid_url", "Only local file addresses are allowed");
    return u.href;
  }
  if (scheme === "http" || scheme === "https") {
    let u: URL;
    try {
      u = new URL(text);
    } catch {
      throw browserError("invalid_url", `Invalid address: ${text}`);
    }
    if (u.hostname === "") throw browserError("invalid_url", `Invalid address: ${text}`);
    return u.href;
  }
  throw browserError("invalid_url", onlyWebMessage(allowFile));
}

/**
 * What the Browser view toolbar and tab routes accept: empty text is `about:blank`, addresses and local paths go through
 * `normaliseAddress`, any other plain text becomes a web search (`{q}` in `searchUrl`, else the text is appended).
 * Tools keep `normaliseAddress` and its throw.
 */
export function resolveAddress(input: string, opts: { searchUrl: string }): string {
  const text = input.trim();
  if (text === "") return "about:blank";
  try {
    return normaliseAddress(text, { allowFile: true });
  } catch (e) {
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(text)?.[1]?.toLowerCase();
    const hasScheme = scheme !== undefined && (KNOWN_SCHEMES.has(scheme) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text));
    const isPath = /^\\\\/.test(text) || DRIVE_PATH.test(text);
    if (hasScheme || isPath || !opts.searchUrl) throw e;
    const q = encodeURIComponent(text);
    return opts.searchUrl.includes("{q}") ? opts.searchUrl.split("{q}").join(q) : `${opts.searchUrl}${q}`;
  }
}

/** The local path of a `file:` address (host-less); Windows `/C:/x` becomes `C:\x`. */
export function filePathOf(url: string): string {
  const u = new URL(url);
  let p = decodeURIComponent(u.pathname);
  if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1).replace(/\//g, "\\");
  return p;
}

/** The checks before `Page.navigate` to a `file:` address (browser.md File addresses). */
export async function checkLocalFile(url: string): Promise<void> {
  if (/^file:\/\/(?!\/)/i.test(url)) throw browserError("invalid_url", "Only local file addresses are allowed");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw browserError("invalid_url", `Invalid address: ${url}`);
  }
  if (u.protocol !== "file:" || u.host !== "") throw browserError("invalid_url", "Only local file addresses are allowed");
  const path = filePathOf(url);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch {
    throw browserError("not_found", `No such file: ${path}`);
  }
  if (info.isDirectory()) throw browserError("invalid_url", `${path} is a folder; open a file`);
  if (!info.isFile()) throw browserError("not_found", `No such file: ${path}`);
  if (!FILE_EXTENSIONS.has(extname(path).toLowerCase())) {
    throw browserError("invalid_url", "file: addresses open only html, htm, xhtml, svg, txt, json, xml and image files");
  }
}
