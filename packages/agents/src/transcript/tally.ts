import { closeSync, openSync, readSync } from "node:fs";
import type { CacheState } from "../types";
import { parseLines, tailEntries } from "./util";

export interface Tally {
  offset: number;
  tokens: number;
  /** Total counted per assistant message id (one entry per content block repeats the usage). */
  seen: Record<string, number>;
  /** Input + cache tokens of the last non-sidechain assistant turn. */
  lastContext?: number;
  /** Model of the last non-sidechain assistant turn; the head/tail scan misses it when the file's ends hold no assistant turn. */
  model?: string;
}

const CHUNK = 1024 * 1024;
const TTL_5M = 5 * 60_000;
const TTL_1H = 60 * 60_000;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Incremental token tally: 1 MB chunks from the stored offset, complete lines only; a shrunk file restarts. */
export function updateTally(file: string, size: number, prev: Tally | null): Tally {
  const t: Tally = prev && size >= prev.offset ? prev : { offset: 0, tokens: 0, seen: {} };
  if (size === t.offset) return t;
  const fd = openSync(file, "r");
  try {
    let pos = t.offset;
    let rest = Buffer.alloc(0);
    while (pos < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK, size - pos));
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      pos += n;
      const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      const nl = buf.lastIndexOf(0x0a);
      if (nl < 0) {
        rest = buf;
        continue;
      }
      for (const e of parseLines(buf.subarray(0, nl).toString("utf8"), false, false)) {
        if (e.type !== "assistant") continue;
        const u = e.message?.usage;
        if (!u || typeof u !== "object") continue;
        const input = num(u.input_tokens);
        const cc = num(u.cache_creation_input_tokens);
        const cr = num(u.cache_read_input_tokens);
        const total = input + num(u.output_tokens) + cc + cr;
        const id = typeof e.message?.id === "string" && e.message.id ? e.message.id : typeof e.uuid === "string" ? e.uuid : undefined;
        if (id) {
          t.tokens += total - (t.seen[id] ?? 0);
          t.seen[id] = total;
        } else t.tokens += total;
        if (e.isSidechain !== true) {
          t.lastContext = input + cc + cr;
          const m = e.message?.model;
          if (typeof m === "string" && m && m !== "<synthetic>") t.model = m;
        }
      }
      t.offset += nl + 1;
      rest = buf.subarray(nl + 1);
    }
  } finally {
    closeSync(fd);
  }
  return t;
}

/** Context window size in tokens: the statusline's when it fits, else 1M for a `[1m]` model or use above 200k, else 200k. */
export function contextWindowOf(model: string, used: number, statuslineWindow?: number | null): number {
  return statuslineWindow && statuslineWindow >= used ? statuslineWindow : /\[1m\]/i.test(model) || used > 200_000 ? 1_000_000 : 200_000;
}

/** Context used in percent; only for `claude-*` models. */
export function contextPercentOf(model: string | null, used: number, statuslineWindow?: number): number | null {
  if (!used || !model || !/^claude-/i.test(model)) return null;
  const window = contextWindowOf(model, used, statuslineWindow);
  return Math.min(100, Math.round((used / window) * 100));
}

/** Prompt-cache state from the last 512 KB: newest assistant entry with usage and a timestamp; ttl 1 h when the newest cache write held 1 h tokens, else 5 min. */
export function cacheStateOf(file: string, size: number): CacheState | null {
  const entries = tailEntries(file, size);
  let lastAt: number | undefined;
  let ttlMs: number | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    const u = e.type === "assistant" ? e.message?.usage : undefined;
    if (!u || typeof u !== "object") continue;
    if (lastAt === undefined) {
      const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
      if (!Number.isFinite(at)) continue;
      lastAt = at;
    }
    const c = u.cache_creation;
    if (c && Number(c.ephemeral_1h_input_tokens) > 0) {
      ttlMs = TTL_1H;
      break;
    }
    if ((c && Number(c.ephemeral_5m_input_tokens) > 0) || Number(u.cache_creation_input_tokens) > 0) {
      ttlMs = TTL_5M;
      break;
    }
  }
  return lastAt === undefined ? null : { lastRequestAt: lastAt, ttlMs: ttlMs ?? TTL_5M };
}

/** Pending background agents plus workflows of the last `turn_duration` (0 when none or a later turn came). */
export function agentsPendingOf(file: string, size: number): number | null {
  const entries = tailEntries(file, size);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.isSidechain === true) continue;
    if (e.type === "system" && e.subtype === "turn_duration") return num(Number(e.pendingBackgroundAgentCount)) + num(Number(e.pendingWorkflowCount));
    if (e.type === "assistant") return 0;
    if (e.type !== "user" || e.isMeta === true) continue;
    const c = e.message?.content;
    if (typeof c === "string" && (c.startsWith("<command-name>") || c.startsWith("<local-command-"))) continue;
    return 0;
  }
  return 0;
}
