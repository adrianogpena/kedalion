import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { signal, type Signal } from "../core/signal";

export type AppInfo = {
  name: string;
  version: string;
  commit: string;
  platform: string;
  arch: string;
  hostname: string;
  bun: string;
  dataDir: string;
  startedAt: number;
  port?: number;
};

type Def<Id extends string, I, O> = RouteShape & {
  id: Id;
  input: { _zod: { input: I } };
  output: { _zod: { output: O } };
};
type InfoDef = Def<"info", Record<string, never>, AppInfo>;
type OpenDef = Def<"app.openFolder", { what: "logs" | "data" }, { ok: true }>;

export const info: Signal<AppInfo | undefined> = signal<AppInfo | undefined>(undefined);

let pending: Promise<AppInfo | undefined> | undefined;

/** Reads `info` once (again after a failure). */
export function loadInfo(): Promise<AppInfo | undefined> {
  if (info.get()) return Promise.resolve(info.get());
  pending ??= rpc<InfoDef>("info", {})
    .then((v) => {
      info.set(v);
      return v;
    })
    .catch(() => undefined)
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

export function resetInfo(): void {
  info.set(undefined);
  pending = undefined;
}

/** The server message of a failed call, else "". */
export function messageOf(e: unknown): string {
  return e instanceof RpcError ? e.message : "";
}

/** Opens the log or data folder through the server. */
export async function openFolder(what: "logs" | "data"): Promise<void> {
  await rpc<OpenDef>("app.openFolder", { what });
}
