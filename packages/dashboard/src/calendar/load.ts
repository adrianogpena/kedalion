import { dashboardInvalid, readLimited, sourceFetch } from "../ext/g3";
import type { SourceCtx } from "../types";
import { addDays, dayKey, isKey } from "./dates";
import { expandIcs, type IcsEvent } from "./ics";

export const ICS_CACHE_MS = 5 * 60_000;
export const ICS_MAX_BYTES = 5_000_000;

const cache = new Map<string, { at: number; text: string }>();

/** Empties the per-URL text cache (tests). */
export const clearIcsCache = (): void => cache.clear();

const BAD_URL = "The calendar URL is not valid";
const TOO_LARGE = "The calendar file is too large";

async function icsText(ctx: Pick<SourceCtx, "fetch" | "signal" | "now" | "manual">, rawUrl: string): Promise<string> {
  const url = rawUrl.trim().replace(/^webcals?:/i, "https:");
  const now = ctx.now();
  const hit = cache.get(url);
  if (hit && !ctx.manual && now - hit.at < ICS_CACHE_MS) return hit.text;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw dashboardInvalid(BAD_URL);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw dashboardInvalid(BAD_URL);
  const res = await sourceFetch(ctx, parsed.href, { headers: { accept: "text/calendar, text/plain, */*" } });
  const { text, truncated } = await readLimited(res, ICS_MAX_BYTES);
  if (truncated) throw dashboardInvalid(TOO_LARGE);
  for (const [k, v] of cache) if (now - v.at >= ICS_CACHE_MS) cache.delete(k);
  cache.set(url, { at: now, text });
  return text;
}

/** The events overlapping the local days `from` (default today) .. `from + days - 1` (1-62); an empty URL gives []. */
export async function loadIcs(ctx: Pick<SourceCtx, "fetch" | "signal" | "now" | "manual">, url: string, from?: string, days = 30): Promise<IcsEvent[]> {
  if (!url.trim()) return [];
  const first = from && isKey(from) ? from : dayKey(new Date(ctx.now()));
  const span = Math.min(62, Math.max(1, Math.floor(Number.isFinite(days) ? days : 30)));
  return expandIcs(await icsText(ctx, url), first, addDays(first, span - 1));
}
