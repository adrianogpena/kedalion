// Shared parts of the UI routes (g16): error shapes, the route wrapper (input check, lazy start, error mapping). Spec: browser.md L389-402.
import { AppError, type RouteDef } from "@kedalion/contract";
import { badRequest as coreBadRequest, type RouteImpl } from "@kedalion/core";
import type { z } from "zod";
import type { BrowserService, TabRecord } from "../types";
import type { RouteDeps } from "./deps";

export const badRequest = (): AppError => coreBadRequest();
export const unknownTab = (): AppError => new AppError("notfound", "unknownTab", "Unknown tab.");
export const browserUnavailable = (detail?: unknown): AppError =>
  new AppError("internal", "browserUnavailable", "The browser is not running", detail);
export const noWebStorage = (): AppError => new AppError("invalid", "noWebStorage", "This page has no web storage.");

/** The caller of every UI route. */
export const USER = "user";

/** Service-level error codes that have a UI code of their own. */
function mapError(e: unknown): unknown {
  if (e instanceof AppError) {
    if (e.code === "unknown_tab") return unknownTab();
    if (e.code === "browser_unavailable") return browserUnavailable(e.message);
  }
  return e;
}

export interface RouteCtx {
  svc: BrowserService;
  deps: RouteDeps;
  signal: AbortSignal;
}

/**
 * A route implementation: the input is checked against the route's schema (`badRequest`), the browser is started when
 * `start` is not false (a failure is `browserUnavailable`), and service errors map to the UI codes.
 */
export function impl<D extends RouteDef>(
  def: D,
  deps: RouteDeps,
  fn: (input: z.output<D["input"]>, c: RouteCtx) => unknown,
  opts: { start?: boolean } = {},
): RouteImpl {
  return {
    def,
    async handler(input, ctx) {
      const parsed = def.input.safeParse(input);
      if (!parsed.success) throw badRequest();
      try {
        let svc: BrowserService;
        try {
          svc = deps.service();
        } catch (e) {
          throw browserUnavailable(e instanceof Error ? e.message : String(e));
        }
        if (opts.start !== false) {
          try {
            await svc.ready();
          } catch (e) {
            throw browserUnavailable(e instanceof Error ? e.message : String(e));
          }
        }
        return await fn(parsed.data as z.output<D["input"]>, { svc, deps, signal: ctx?.signal ?? new AbortController().signal });
      } catch (e) {
        throw mapError(e);
      }
    },
  };
}

/** The record of a tab the registry knows; `unknownTab` otherwise. */
export function tabOf(svc: BrowserService, id: string): TabRecord {
  const rec = svc.list().find((t) => t.id === id);
  if (!rec) throw unknownTab();
  return rec;
}
