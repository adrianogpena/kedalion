/** Byte routes outside RPC: `GET /api/fs/raw`, `POST /api/fs/upload`. Reject with the ui `RpcError`. */
import type { Written } from "@kedalion/contract/explorer";
import { RpcError, TOKEN_KEY, toError } from "../../../ui/src/core/rpc";
import { uiCoreStrings as coreStrings } from "@kedalion/strings";
import type { FileRef } from "../types";

/** An abort rejects with the fetch error; a lost connection with a `network` RpcError. */
async function send<T>(url: string, init: RequestInit, read: (res: Response) => Promise<T>): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (token) headers["x-kedalion-token"] = token;
  try {
    const res = await fetch(url, { ...init, headers });
    if (!res.ok) throw await toError(res);
    return await read(res);
  } catch (e) {
    if (e instanceof RpcError || init.signal?.aborted) throw e;
    throw new RpcError(0, "internal", "network", coreStrings.networkError);
  }
}

export function fetchRaw(ref: FileRef, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<Blob> {
  const query = new URLSearchParams({ root: ref.project, path: ref.path });
  if (opts.limit !== undefined) query.set("limit", String(opts.limit));
  return send(`/api/fs/raw?${query}`, { method: "GET", signal: opts.signal }, (res) => res.blob());
}

export function uploadFile(ref: FileRef, body: Blob, opts: { onExisting?: "replace" | "keepBoth"; signal?: AbortSignal } = {}): Promise<Written> {
  const query = new URLSearchParams({ root: ref.project, path: ref.path });
  if (opts.onExisting) query.set("onExisting", opts.onExisting);
  const init = { method: "POST", headers: { "content-type": "application/octet-stream" }, body, signal: opts.signal };
  return send(`/api/fs/upload?${query}`, init, async (res) => (await res.json()) as Written);
}
