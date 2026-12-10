// Local tool helpers of g13 (g8's helpers were not committed when g13 ran: tabs are resolved through getBrowserService directly).
import type { ToolCtx } from "@kedalion/mcp/context";
import { z } from "zod";
import { getBrowserService } from "../../holder";
import type { BrowserService, Caller, ResolveKind, TabRecord } from "../../types";
import { browserError } from "../../ext/g1";

export const tabArg = z.string().optional().describe("Tab id from browser_tabs; default the tab of this session.");

export const callerOf = (ctx: ToolCtx): Caller => ctx.caller?.launchId ?? null;

/** The service (started when needed) and the resolved tab. */
export async function tabOf(ctx: ToolCtx, tab: string | undefined, kind: ResolveKind): Promise<{ svc: BrowserService; rec: TabRecord }> {
  const svc = getBrowserService();
  await svc.ready();
  return { svc, rec: svc.resolveTab(callerOf(ctx), tab, kind) };
}

/** Truncates, clamps; a non-finite or missing value gives the fallback. */
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? Math.trunc(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function eventsOf(svc: BrowserService, rec: TabRecord) {
  const events = svc.events(rec.id);
  if (!events) throw browserError("unknown_tab", `Unknown tab: ${rec.id}. Use browser_tabs to list the tabs.`);
  return events;
}

/** The profile-wide warning on its own line (empty when no other session has tabs). */
export function withWarning(text: string, svc: BrowserService, ctx: ToolCtx): string {
  const warning = svc.profileWarning(callerOf(ctx));
  return warning ? `${text}\n${warning}` : text;
}
