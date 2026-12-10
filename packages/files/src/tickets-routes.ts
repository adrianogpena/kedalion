import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { Readable } from "node:stream";
import { AppError, route } from "@kedalion/contract";
import { errorResponse, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { badPath, fsError, notAFile } from "./confine";
import { fsHolder } from "./holder";
import { MIME } from "./raw";
import { createTickets, type Tickets } from "./tickets";

const VIEW_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const VIEW_CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; sandbox allow-scripts";

/** The ticket store; tests replace it. */
export const ticketRuntime: { tickets: Tickets } = { tickets: createTickets() };

const invalidView = () => new AppError("forbidden", "invalidTicket", "This preview expired. Open it again.");
const invalidDownload = () => new AppError("forbidden", "invalidTicket", "Invalid or expired download link.");

const where = { root: z.string().min(1).max(200), path: z.string().max(4096) };
export const downloadTicketRoute = route({ id: "files.downloadTicket", input: z.strictObject(where), output: z.looseObject({}) });
export const viewTicketRoute = route({ id: "files.viewTicket", input: z.strictObject(where), output: z.looseObject({}) });

async function fileTarget(root: string, path: string) {
  const loc = await fsHolder.get().locate(root, path, { mustExist: true, readOut: true });
  const st = await stat(loc.real).catch((err) => {
    throw fsError(err);
  });
  if (!loc.segments.length || st.isDirectory()) throw notAFile();
  return { loc, size: st.size };
}

export async function downloadTicket(root: string, path: string): Promise<{ ticket: string; name: string }> {
  const { loc } = await fileTarget(root, path);
  const name = basename(loc.abs);
  return { ticket: ticketRuntime.tickets.issueDownload({ file: loc.real, name }), name };
}

export async function viewTicket(root: string, path: string): Promise<{ url: string }> {
  const { loc } = await fileTarget(root, path);
  const id = ticketRuntime.tickets.issueView({ root, dir: loc.segments.slice(0, -1) });
  return { url: `/api/fs/view/${id}/${encodeURIComponent(loc.segments.at(-1)!)}` };
}

export const ticketRoutes: RouteImpl[] = [
  { def: downloadTicketRoute, handler: (i: { root: string; path: string }) => downloadTicket(i.root, i.path) },
  { def: viewTicketRoute, handler: (i: { root: string; path: string }) => viewTicket(i.root, i.path) },
];

const failure = (err: unknown) => {
  const e = fsError(err);
  return errorResponse(e instanceof AppError ? e : new AppError("internal", "internal", "Something went wrong."));
};

const body = (file: string, size: number) =>
  size === 0 ? new Uint8Array() : (Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>);

/** `GET /api/fs/download?t=`: an attachment, one use. The shell checks Host and Origin first. */
export async function downloadHandler(_req: Request, url: URL): Promise<Response> {
  try {
    const found = ticketRuntime.tickets.redeemDownload(url.searchParams.get("t") ?? "");
    if (!found) throw invalidDownload();
    const st = await stat(found.file).catch((err) => {
      throw fsError(err);
    });
    return new Response(body(found.file, st.size), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(st.size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return failure(err);
  }
}

/** `GET /api/fs/view/<id>/<rel...>`: the previewed file and its relative assets (links may leave the root). */
export async function viewHandler(_req: Request, url: URL): Promise<Response> {
  try {
    const [, id, ...rest] = url.pathname.slice("/api/fs/view/".length - 1).split("/");
    const view = ticketRuntime.tickets.view(id ?? "");
    if (!view) throw invalidView();
    let segments: string[];
    try {
      segments = rest.map(decodeURIComponent);
    } catch {
      throw badPath();
    }
    const loc = await fsHolder.get().locate(view.root, [...view.dir, ...segments].join("/"), { mustExist: true, readOut: true });
    const st = await stat(loc.real).catch((err) => {
      throw fsError(err);
    });
    if (st.isDirectory()) throw notAFile();
    const ext = extname(loc.real).toLowerCase();
    return new Response(body(loc.real, st.size), {
      headers: {
        "Content-Type": VIEW_TYPES[ext] ?? MIME[ext] ?? "application/octet-stream",
        "Content-Length": String(st.size),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": VIEW_CSP,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return failure(err);
  }
}
