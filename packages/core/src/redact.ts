export const MIN_SECRET_LENGTH = 6;
export const CHUNK_SIZE = 64 * 1024;
export const MASK = "***";

const PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9]{6,}/g,
  /github_pat_[A-Za-z0-9_]{6,}/g,
  /xox[bp]-[A-Za-z0-9-]{6,}/g,
  /Bearer \S+/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
];

export interface Redactor {
  addSecret(value: string): () => void;
  setVaultSource(values: () => string[]): void;
  redact(text: string): string;
  longestSecret(): number;
}

export function createRedactor(opts: { vaultValues?: () => string[]; chunkSize?: number } = {}): Redactor {
  const secrets = new Set<string>();
  let vault = opts.vaultValues ?? (() => []);
  const chunkSize = opts.chunkSize ?? CHUNK_SIZE;

  const known = (): string[] => {
    const all = new Set<string>();
    for (const s of vault()) if (s.length >= MIN_SECRET_LENGTH) all.add(s);
    for (const s of secrets) all.add(s);
    return [...all].sort((a, b) => b.length - a.length);
  };

  const maskChunk = (text: string, list: string[]): string => {
    let out = text;
    for (const s of list) if (out.includes(s)) out = out.split(s).join(MASK);
    for (const p of PATTERNS) out = out.replace(p, MASK);
    return out;
  };

  const redact = (text: string): string => {
    const list = known();
    if (text.length <= chunkSize) return maskChunk(text, list);
    let out = "";
    let pos = 0;
    while (pos < text.length) {
      const end = Math.min(pos + chunkSize, text.length);
      // A known secret that crosses `end` lies within the overlap (longest secret length - 1) after it:
      // the chunk is extended to cover it whole and the next chunk starts after it.
      const stop = end >= text.length ? end : findCrossing(text, list, pos, end);
      out += maskChunk(text.slice(pos, stop), list);
      pos = stop;
    }
    return out;
  };

  return {
    addSecret(value) {
      if (value.length < MIN_SECRET_LENGTH) return () => {};
      secrets.add(value);
      return () => void secrets.delete(value);
    },
    setVaultSource(values) {
      vault = values;
    },
    redact,
    longestSecret: () => known()[0]?.length ?? 0,
  };
}

function findCrossing(text: string, list: string[], pos: number, end: number): number {
  let farthest = end;
  for (const s of list) {
    let from = Math.max(pos, end - s.length + 1);
    for (;;) {
      const i = text.indexOf(s, from);
      if (i === -1 || i >= end) break;
      if (i + s.length > end) farthest = Math.max(farthest, i + s.length);
      from = i + 1;
    }
  }
  return farthest;
}
