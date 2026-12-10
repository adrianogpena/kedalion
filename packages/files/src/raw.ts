import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { fileTooLarge, fsError, notAFile } from "./confine";
import { fsHolder } from "./holder";

export const MAX_RAW_BYTES = 50_000_000;

const TEXT = "text/plain; charset=utf-8";
export const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".txt": TEXT,
  ".md": TEXT,
  ".log": TEXT,
  ".csv": TEXT,
  ".json": TEXT,
};

/** The file's bytes with a MIME by extension; `limit` returns only the first bytes. Not a route: core RPC has no binary route kind. */
export async function rawResponse(rootId: string, rel: string, limit?: number): Promise<Response> {
  const fs = fsHolder.get();
  const loc = await fs.locate(rootId, rel, { mustExist: true, readOut: true });
  const st = await stat(loc.real).catch((err) => {
    throw fsError(err);
  });
  if (st.isDirectory()) throw notAFile();
  const head = limit !== undefined && Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
  if (!head && st.size > MAX_RAW_BYTES) throw fileTooLarge();
  const length = head ? Math.min(head, st.size) : st.size;
  const body = length === 0 ? new Uint8Array() : (Readable.toWeb(createReadStream(loc.real, { start: 0, end: length - 1 })) as unknown as ReadableStream<Uint8Array>);
  return new Response(body, {
    headers: {
      "Content-Type": MIME[extname(loc.real).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": String(length),
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": "no-store",
    },
  });
}
