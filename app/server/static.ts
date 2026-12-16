// g5: static UI files from app/web/dist (app.md L205-207).
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

const DEPTHS = new Set(["ink", "dusk", "slate", "paper", "auto"]);
const DENSITIES = new Set(["compact", "cozy", "roomy"]);

export interface Appearance {
  depth?: unknown;
  density?: unknown;
  nightShift?: unknown;
  menuLabels?: unknown;
  reduceMotion?: unknown;
  /** `editor.syntaxTheme`: the Nocturne family re-colours the whole app. */
  syntaxTheme?: unknown;
}

export interface StaticOptions {
  /** `app/web/dist`. */
  dir: string;
  port(): number;
  appearance?(): Appearance;
}

export function csp(port: number): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self' ws://127.0.0.1:${port}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

const notFound = (text = "Not found") =>
  new Response(text, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });

/** The theme before first paint: depth, palette and density as attributes of `<html>` and a `color-scheme` style. */
export function themeIndex(html: string, appearance: Appearance | undefined): string {
  const depth = typeof appearance?.depth === "string" && DEPTHS.has(appearance.depth) ? appearance.depth : "auto";
  const density = typeof appearance?.density === "string" && DENSITIES.has(appearance.density) ? appearance.density : "cozy";
  const scheme = depth === "auto" ? "light dark" : depth === "paper" ? "light" : "dark";
  let attrs = ` data-theme="${depth}"`;
  if (appearance?.syntaxTheme === "nocturne-tinted") attrs += ` data-palette="tinted"`;
  if (density !== "cozy") attrs += ` data-density="${density}"`;
  if (appearance?.nightShift === true) attrs += ` data-nightshift=""`;
  if (appearance?.reduceMotion === "on") attrs += ` data-motion="reduce"`;
  if (appearance?.menuLabels !== true) attrs += ` data-rail="mini"`;
  let out = /<html(\s|>)/i.test(html) ? html.replace(/<html/i, `<html${attrs}`) : html;
  const style = `<style id="kd-theme">:root{color-scheme:${scheme}}</style>`;
  out = /<\/head>/i.test(out) ? out.replace(/<\/head>/i, `${style}</head>`) : out;
  return out;
}

export function createStatic(opts: StaticOptions): (req: Request, url: URL) => Promise<Response> {
  const root = resolve(opts.dir);

  async function isFile(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  }

  async function index(): Promise<Response> {
    const file = join(root, "index.html");
    if (!(await isFile(file))) return notFound("UI not found. Run the web build first.");
    const html = themeIndex(await readFile(file, "utf8"), opts.appearance?.());
    return new Response(html, {
      headers: {
        "Content-Type": MIME[".html"]!,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": csp(opts.port()),
      },
    });
  }

  return async (req, url) => {
    if (req.method !== "GET" && req.method !== "HEAD") return notFound();
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return notFound();
    }
    if (path.includes("\0")) return notFound();
    const parts = path.split(/[\\/]/);
    if (parts.includes("..")) return notFound();
    const rel = parts.filter((p) => p !== "" && p !== ".").join("/");
    if (rel === "" || rel === "index.html") return index();
    const full = resolve(root, rel);
    if (full !== root && !full.startsWith(root + sep)) return notFound();
    if (!(await isFile(full))) return index();
    const body = await readFile(full);
    return new Response(req.method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": MIME[extname(full).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": String(body.byteLength),
        "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  };
}
