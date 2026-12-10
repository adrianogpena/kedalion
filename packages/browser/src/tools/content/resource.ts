import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import type { CdpSession } from "@kedalion/cdp";
import { sanitiseFileName } from "../../ext/g4";
import { describeEval, runtimeEval } from "../../ext/g7";
import { writeAtomic } from "../common/files";

/** The real type of the bytes (servers often send WebP under a .png or .gif name). */
export function sniffMime(b: Uint8Array): string | undefined {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(4, 0x66, 0x74, 0x79, 0x70) && (at(8, 0x61, 0x76, 0x69, 0x66) || at(8, 0x61, 0x76, 0x69, 0x73))) return "image/avif";
  if (at(0, 0x42, 0x4d)) return "image/bmp";
  if (at(0, 0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
  const head = new TextDecoder().decode(b.slice(0, 256)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) return "text/html";
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return "application/pdf";
  return undefined;
}

const EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/x-icon": ".ico",
  "image/svg+xml": ".svg",
  "text/html": ".html",
  "application/pdf": ".pdf",
};
export const extFor = (mime: string | undefined): string => (mime ? (EXT[mime.split(";")[0]!.trim()] ?? "") : "");

/** File name for a downloaded resource: last path segment that looks like a file name, cleaned, with the extension of the real type. */
export function fileNameFor(url: string, mime: string | undefined): string {
  let base = "file";
  let bare = true;
  try {
    const parts = new URL(url).pathname
      .split("/")
      .filter(Boolean)
      .map((p) => {
        try {
          return decodeURIComponent(p);
        } catch {
          return p;
        }
      });
    const named = [...parts].reverse().find((p) => /\.[a-z0-9]{2,5}$/i.test(p));
    bare = !named;
    base = named ?? parts.at(-1) ?? new URL(url).hostname;
  } catch {
    // not a URL: keep the default name
  }
  base = sanitiseFileName(base).replace(/^\.+/, "").slice(0, 120) || "file";
  const ext = extFor(mime);
  const own = bare ? "" : extname(base);
  if (ext && own.toLowerCase() !== ext && !(ext === ".jpg" && own.toLowerCase() === ".jpeg")) base = (own ? base.slice(0, -own.length) : base) + ext;
  return base;
}

/** `dir/name`, or `dir/name-2`, `-3`... when taken (on disk or in `taken`). */
export function uniqueFile(dir: string, name: string, taken: Set<string> = new Set()): string {
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; ; i++) {
    const p = join(dir, i === 1 ? name : `${stem}-${i}${ext}`);
    if (!taken.has(p.toLowerCase()) && !existsSync(p)) {
      taken.add(p.toLowerCase());
      return p;
    }
  }
}

export const kb = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10_240 ? 1 : 0)} KB`);

export interface Fetched {
  bytes: Uint8Array;
  mime: string;
}

const DEFAULT_MAX_BYTES = 100 * 1_048_576;

/**
 * Fetches `url` through the page's session (its cookies, its network stack, no CORS) in 1 MB chunks, so files a site
 * refuses to plain HTTP clients still load. Falls back to a fetch from the page (30 s).
 */
export async function fetchResource(session: CdpSession, url: string, opts: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Fetched> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  let first: string | undefined;
  try {
    const tree: any = await session.send("Page.getFrameTree");
    const frameId = tree?.frameTree?.frame?.id;
    const r: any = await session.send("Network.loadNetworkResource", { ...(frameId ? { frameId } : {}), url, options: { disableCache: false, includeCredentials: true } });
    const res = r?.resource;
    if (res?.success && res.stream) {
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        for (;;) {
          if (opts.signal?.aborted) throw new Error("aborted");
          const part: any = await session.send("IO.read", { handle: res.stream, size: 1 << 20 });
          if (part.data) {
            const chunk = Buffer.from(part.data, part.base64Encoded ? "base64" : "utf8");
            total += chunk.length;
            if (total > maxBytes) throw new Error(`larger than ${kb(maxBytes)}`);
            chunks.push(chunk);
          }
          if (part.eof) break;
        }
      } finally {
        void Promise.resolve(session.send("IO.close", { handle: res.stream })).catch(() => undefined);
      }
      if (res.httpStatusCode && res.httpStatusCode >= 400) throw new Error(`HTTP ${res.httpStatusCode}`);
      const bytes = new Uint8Array(Buffer.concat(chunks));
      const header = Object.entries((res.headers ?? {}) as Record<string, string>).find(([k]) => k.toLowerCase() === "content-type")?.[1];
      return { bytes, mime: sniffMime(bytes) ?? header?.split(";")[0]?.trim() ?? "application/octet-stream" };
    }
    first = res?.netErrorName ?? (res?.httpStatusCode ? `HTTP ${res.httpStatusCode}` : "not loaded");
  } catch (e) {
    first = (e as Error).message;
    if (/^HTTP \d+$|^larger than|^aborted$/.test(first)) throw e;
  }
  const r = describeEval(
    await runtimeEval(
      session,
      `fetch(${JSON.stringify(url)}, { credentials: 'include' }).then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); const b = await r.blob(); const d = await new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); }); return { type: b.type, status: r.status, data: String(d).split(',')[1] || '' }; })`,
      { awaitPromise: true, returnByValue: true, timeoutMs: 30_000 },
    ),
  );
  if (!r.ok) throw new Error(`${first ? `${first}; ` : ""}page fetch: ${r.text}`);
  const v = r.value as { type: string; data: string };
  const bytes = new Uint8Array(Buffer.from(v.data, "base64"));
  if (bytes.length > maxBytes) throw new Error(`larger than ${kb(maxBytes)}`);
  return { bytes, mime: sniffMime(bytes) ?? (v.type || "application/octet-stream") };
}

/**
 * Converts image bytes to PNG in the page (first frame of an animation), scaled up without smoothing to at least `minSize` px
 * on the short side and down to at most `maxSize` px on the long side; `error` when the page cannot decode it.
 */
export async function toPng(session: CdpSession, bytes: Uint8Array, minSize = 0, maxSize = 4096): Promise<{ data: string; w: number; h: number } | { error: string }> {
  const b64 = Buffer.from(bytes).toString("base64");
  const r = describeEval(
    await runtimeEval(
      session,
      `(async () => {
      const raw = atob(${JSON.stringify(b64)});
      const u = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u]));
      const up = Math.max(1, Math.ceil(${minSize} / Math.max(1, Math.min(bmp.width, bmp.height))));
      const k = Math.min(up, ${maxSize} / Math.max(bmp.width, bmp.height));
      const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = k < 1;
      g.drawImage(bmp, 0, 0, c.width, c.height);
      const out = await c.convertToBlob({ type: 'image/png' });
      const d = await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(out); });
      return { data: String(d).split(',')[1], w: c.width, h: c.height };
    })()`,
      { awaitPromise: true, returnByValue: true, timeoutMs: 30_000 },
    ),
  );
  if (!r.ok) return { error: r.text };
  return r.value as { data: string; w: number; h: number };
}

export interface SavedFile {
  url: string;
  path?: string;
  mime?: string;
  bytes?: number;
  error?: string;
}

/** Downloads each URL through the page's session into `dir` (as PNG when `png`), 4 at a time; files are written atomically. */
export async function downloadAll(session: CdpSession, urls: string[], dir: string, png: boolean, signal?: AbortSignal): Promise<SavedFile[]> {
  const taken = new Set<string>();
  const out: SavedFile[] = new Array(urls.length);
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const url = urls[i]!;
      try {
        const res = await fetchResource(session, url, signal ? { signal } : {});
        let bytes = res.bytes;
        let mime = res.mime;
        if (png && mime.startsWith("image/") && mime !== "image/png" && mime !== "image/svg+xml") {
          const c = await toPng(session, bytes);
          if ("data" in c) {
            bytes = new Uint8Array(Buffer.from(c.data, "base64"));
            mime = "image/png";
          }
        }
        const path = uniqueFile(dir, fileNameFor(url, mime), taken);
        await writeAtomic(path, bytes);
        out[i] = { url, path, mime, bytes: bytes.length };
      } catch (e) {
        out[i] = { url, error: (e as Error).message };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, worker));
  return out;
}

/** `<downloads>/kedalion/<host without www, unsafe chars _>[/sub]`. */
export function defaultDir(downloads: string, url: string, sub = ""): string {
  let host = "page";
  try {
    host = new URL(url).hostname.replace(/^www\./, "") || host;
  } catch {
    // keep the default
  }
  const dir = join(downloads, "kedalion", host.replace(/[^a-z0-9.-]/gi, "_"));
  return sub ? join(dir, sub) : dir;
}
