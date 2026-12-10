import { select } from "@kedalion/contract/json-path";

export interface KeptBody {
  bytes: Uint8Array;
  contentType: string;
  url: string;
}

export interface ViewOptions {
  select?: string;
  grep?: string;
  offset?: number;
  limit?: number;
  defaultLimit?: number;
}

export interface BodyView {
  /** The window of the shown text. */
  out: string;
  /** Length of the shown text (after select and grep). */
  total: number;
  start: number;
  end: number;
}

const clamp = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.trunc(v), min), max) : fallback;

export const isTextual = (contentType: string, bytes: Uint8Array) =>
  /json|xml|text|javascript|html|yaml|csv|x-www-form/i.test(contentType) || !bytes.subarray(0, 1000).includes(0);

/** JSON re-indented with two spaces; anything unparsable stays raw. */
export function prettyBody(text: string, contentType: string): string {
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // raw
    }
  }
  return text;
}

/** Case-insensitive substring match, one context line each side, groups separated by `--`. */
export function grepLines(text: string, needle: string): string {
  const lines = text.split("\n");
  const q = needle.toLowerCase();
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (line.toLowerCase().includes(q)) for (let j = Math.max(0, i - 1); j <= Math.min(lines.length - 1, i + 1); j++) keep.add(j);
  });
  const out: string[] = [];
  let prev = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (prev >= 0 && i > prev + 1) out.push("--");
    out.push(lines[i]!);
    prev = i;
  }
  return out.join("\n");
}

/** The text after `select` and `grep`, before the window (what `saveTo` writes). */
export function shownText(text: string, contentType: string, opts: Pick<ViewOptions, "select" | "grep"> = {}): string {
  let shown = prettyBody(text, contentType);
  if (opts.select) {
    try {
      const picked = select(JSON.parse(text), opts.select);
      shown = picked === undefined ? `(no value at ${opts.select})` : typeof picked === "string" ? picked : JSON.stringify(picked, null, 2);
    } catch {
      shown = `(body is not JSON; select ignored)\n${shown}`;
    }
  }
  if (opts.grep) shown = grepLines(shown, opts.grep) || `(no line contains "${opts.grep}")`;
  return shown;
}

/** Pipeline: pretty text, `select`, `grep`, window. */
export function viewBody(text: string, contentType: string, opts: ViewOptions = {}): BodyView {
  const shown = shownText(text, contentType, opts);
  const start = clamp(opts.offset, 0, 0, shown.length);
  const limit = clamp(opts.limit, opts.defaultLimit ?? 6000, 100, 20_000);
  return { out: shown.slice(start, start + limit), total: shown.length, start, end: Math.min(start + limit, shown.length) };
}

export interface BodyStoreOptions {
  maxBytes?: number;
  ttlMs?: number;
  now?: () => number;
}

export interface BodyStore {
  put(id: string, body: KeptBody): void;
  /** The kept body (refreshes its recency); `view` is set when `opts` is given and the body is textual. */
  get(id: string, opts?: ViewOptions): (KeptBody & { view?: BodyView }) | undefined;
  size(): number;
}

/** In memory, byte LRU with TTL; eviction is lazy (on write and read). */
export function createBodyStore(options: BodyStoreOptions = {}): BodyStore {
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
  const ttl = options.ttlMs ?? 30 * 60_000;
  const now = options.now ?? Date.now;
  const items = new Map<string, { body: KeptBody; at: number }>();
  let total = 0;

  const drop = (id: string) => {
    const item = items.get(id);
    if (item) total -= item.body.bytes.length;
    items.delete(id);
  };
  const expire = () => {
    const t = now();
    for (const [id, item] of items) if (t - item.at > ttl) drop(id);
  };

  return {
    put(id, body) {
      expire();
      if (body.bytes.length > maxBytes) return;
      drop(id);
      items.set(id, { body, at: now() });
      total += body.bytes.length;
      while (total > maxBytes) drop(items.keys().next().value as string);
    },
    get(id, opts) {
      expire();
      const item = items.get(id);
      if (!item) return undefined;
      items.delete(id);
      items.set(id, { body: item.body, at: item.at });
      const body = item.body;
      if (!opts || !isTextual(body.contentType, body.bytes)) return body;
      return { ...body, view: viewBody(new TextDecoder().decode(body.bytes), body.contentType, opts) };
    },
    size: () => total,
  };
}

/** The store `send` fills and the rest tools read. */
export const bodyStore = createBodyStore();
