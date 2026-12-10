import type { CdpSession } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import type { ToolCtx } from "@kedalion/mcp/context";
import { browserError } from "../../ext/g1";
import { resolveFrame } from "../../ext/g7";
import { getBrowserService } from "../../holder";
import type { BrowserService, Caller, ResolveKind, TabRecord } from "../../types";

/** The caller of a tool call: the launch id of the MCP session, null when anonymous. */
export function callerOf(ctx: ToolCtx): Caller {
  return ctx.caller.launchId;
}

/** The service with the browser started (lazily). */
export async function readyService(): Promise<BrowserService> {
  const service = getBrowserService();
  await service.ready();
  return service;
}

/** getBrowserService().ready(), resolveTab, guard (a dialog also sends the waiting notification). */
export async function resolveTab(ctx: ToolCtx, tab: string | undefined, kind: ResolveKind, opts?: { skipGuard?: boolean }): Promise<TabRecord> {
  const service = await readyService();
  const rec = service.resolveTab(callerOf(ctx), tab, kind);
  if (!opts?.skipGuard) {
    try {
      service.guard(rec.id);
    } catch (e) {
      if (e instanceof AppError && e.code === "dialog_open") service.notifyWaiting(rec.id, "dialog");
      throw e;
    }
  }
  return rec;
}

export async function pageSession(
  ctx: ToolCtx,
  tab: string | undefined,
  kind: ResolveKind,
  opts?: { frame?: string; skipGuard?: boolean },
): Promise<{ rec: TabRecord; session: CdpSession; frameId?: string; service: BrowserService }> {
  const rec = await resolveTab(ctx, tab, kind, opts?.skipGuard !== undefined ? { skipGuard: opts.skipGuard } : undefined);
  const service = getBrowserService();
  if (opts?.frame) {
    const f = resolveFrame(service.frames(rec.id), opts.frame, rec.id);
    return { rec, session: service.frameSession(rec.id, f.id), frameId: f.id, service };
  }
  return { rec, session: service.session(rec.id), service };
}

/** Trunc, clamp, non-finite -> fallback. */
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** `timeout` error after `ms` unless `p` settles first. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(browserError("timeout", message)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));
