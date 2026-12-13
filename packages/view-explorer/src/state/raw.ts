/** Byte routes outside RPC: `GET /api/fs/raw`, `POST /api/fs/upload`. Reject with the ui `RpcError`. */
import type { Written } from "@kedalion/contract/explorer";
import type { FileRef } from "../types";
import { notImplemented } from "../skeleton";

export function fetchRaw(_ref: FileRef, _opts?: { limit?: number; signal?: AbortSignal }): Promise<Blob> {
  return notImplemented("g12");
}
export function uploadFile(_ref: FileRef, _body: Blob, _opts?: { onExisting?: "replace" | "keepBoth"; signal?: AbortSignal }): Promise<Written> {
  return notImplemented("g12");
}
