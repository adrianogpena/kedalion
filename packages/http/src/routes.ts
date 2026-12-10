import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { AppError, route } from "@kedalion/contract";
import { late, type Dialog, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { bodyStore, isTextual } from "./body-store";
import { send, type HttpCtx } from "./execute";
import type { HttpRequest } from "./request";

export interface HttpHost {
  ctx: HttpCtx & { stores: { dialog: Pick<Dialog, "takeSaveTarget"> } };
}

/** Filled in `start` by the module that owns the `data.http.*` routes (`data`). */
export const httpHost = late<HttpHost>("http routes");

const EXPIRED = "That response is no longer kept (stored responses expire after 30 minutes or when the store is full). Send the request again.";

export const httpSendRoute = route({
  id: "data.http.send",
  input: z.strictObject({
    request: z.looseObject({ method: z.string().max(20), url: z.string().max(4096) }),
    environment: z.string().max(200).optional(),
    vars: z.record(z.string(), z.string()).optional(),
  }),
  output: z.looseObject({ id: z.string(), status: z.number() }),
});
export const httpBodyRoute = route({
  id: "data.http.body",
  input: z.strictObject({ id: z.string().min(1).max(100) }),
  output: z.union([z.strictObject({ text: z.string() }), z.strictObject({ binary: z.literal(true), size: z.number() })]),
});
export const httpSaveRoute = route({
  id: "data.http.save",
  input: z.strictObject({ id: z.string().min(1).max(100), target: z.string().min(1).max(4096) }),
  output: z.strictObject({ ok: z.literal(true), size: z.number() }),
});

export const httpRouteDefs = [httpSendRoute, httpBodyRoute, httpSaveRoute] as const;

/** `data.http.send`, `.body` and `.save`; spread into the `data` module's routes. */
export const httpRoutes: RouteImpl[] = [
  {
    def: httpSendRoute,
    handler: (i: { request: HttpRequest; environment?: string; vars?: Record<string, string> }, rc?: { signal?: AbortSignal }) =>
      send(i.request, { ctx: httpHost.get().ctx, environment: i.environment || undefined, vars: i.vars, signal: rc?.signal, client: "ui" }),
  },
  {
    def: httpBodyRoute,
    handler: (i: { id: string }) => {
      const kept = bodyStore.get(i.id);
      if (!kept) throw new AppError("notfound", "bodyExpired", EXPIRED);
      if (!isTextual(kept.contentType, kept.bytes)) return { binary: true as const, size: kept.bytes.length };
      return { text: new TextDecoder().decode(kept.bytes) };
    },
  },
  {
    def: httpSaveRoute,
    handler: async (i: { id: string; target: string }) => {
      const kept = bodyStore.get(i.id);
      if (!kept) throw new AppError("notfound", "bodyExpired", EXPIRED);
      if (!isAbsolute(i.target) || !httpHost.get().ctx.stores.dialog.takeSaveTarget(i.target)) {
        throw new AppError("forbidden", "notASaveTarget", "Choose where to save first.");
      }
      await mkdir(dirname(i.target), { recursive: true });
      const tmp = `${i.target}.kd-tmp`;
      try {
        await writeFile(tmp, kept.bytes);
        await rename(tmp, i.target);
      } catch (e) {
        throw new AppError("internal", "saveFailed", `Could not write the file: ${e instanceof Error ? e.message : String(e)}`);
      }
      return { ok: true as const, size: kept.bytes.length };
    },
  },
];
