// Tab favicons for the Browser view: read through the page session as a `data:` url, cached per origin. Never touches TabRecord.
import type { CdpSession } from "@kedalion/cdp";

export const FAVICON_MAX_BYTES = 64 * 1024;
export const FAVICON_TIMEOUT_MS = 3000;
export const FAVICON_RETRY_MS = 5 * 60_000;

export interface Favicons {
  /** The cached icon of the page's origin; undefined when none was read. */
  get(url: string): string | undefined;
  /** Reads the icon once per origin, again after `FAVICON_RETRY_MS` when it gave none; true when an answer was cached. Never rejects. */
  load(url: string, session: CdpSession): Promise<boolean>;
  clear(): void;
}

const originOf = (url: string): string | undefined => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
};

const expression = (max: number): string => `(async () => {
  const link = document.querySelector('link[rel~="icon"]');
  const href = link && link.href ? link.href : location.origin + "/favicon.ico";
  const res = await fetch(href);
  if (!res.ok) return null;
  const blob = await res.blob();
  if (blob.size === 0 || blob.size > ${max}) return null;
  return await new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => fail(new Error("read"));
    r.readAsDataURL(blob);
  });
})()`;

export function createFavicons(opts: { timeoutMs?: number; maxBytes?: number; now?: () => number } = {}): Favicons {
  const timeoutMs = opts.timeoutMs ?? FAVICON_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? FAVICON_MAX_BYTES;
  const now = opts.now ?? Date.now;
  /** An icon, or the time the read gave none. */
  const cache = new Map<string, string | number>();
  const inflight = new Set<string>();

  return {
    get(url) {
      const origin = originOf(url);
      const hit = origin ? cache.get(origin) : undefined;
      return typeof hit === "string" ? hit : undefined;
    },
    async load(url, session) {
      const origin = originOf(url);
      if (!origin || inflight.has(origin)) return false;
      const hit = cache.get(origin);
      if (typeof hit === "string" || (hit !== undefined && now() - hit < FAVICON_RETRY_MS)) return false;
      inflight.add(origin);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const read = session.send("Runtime.evaluate", { expression: expression(maxBytes), awaitPromise: true, returnByValue: true }) as Promise<{
          result?: { value?: unknown };
          exceptionDetails?: unknown;
        }>;
        const timeout = new Promise<undefined>((r) => {
          timer = setTimeout(() => r(undefined), timeoutMs);
        });
        const out = await Promise.race([read, timeout]);
        const value = out?.exceptionDetails ? undefined : out?.result?.value;
        const ok = typeof value === "string" && value.startsWith("data:") && value.length <= Math.ceil((maxBytes * 4) / 3) + 200;
        cache.set(origin, ok ? value : now());
      } catch {
        cache.set(origin, now());
      } finally {
        if (timer) clearTimeout(timer);
        inflight.delete(origin);
      }
      return true;
    },
    clear() {
      cache.clear();
      inflight.clear();
    },
  };
}
