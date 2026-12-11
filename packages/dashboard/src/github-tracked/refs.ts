export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export const MAX_TRACKED = 50;

const URL_RE = /^(?:https?:\/\/)?[^/\s]+\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/pull\/(\d+)(?![\d])/i;
const SHORT_RE = /^([^/\s#]+)\/([^/\s#]+)\s*#(\d+)$/;

const okSegment = (s: string): boolean => s !== "." && s !== "..";

/** A PR link of any host (`<host>/<o>/<r>/pull/<n>`) or `owner/repo#123`; null when it is neither. */
export function parseTrackedPrRef(input: string): PrRef | null {
  const text = input.trim();
  const m = URL_RE.exec(text) ?? SHORT_RE.exec(text);
  if (!m) return null;
  const [, owner, repo, num] = m;
  const number = Number(num);
  if (!owner || !repo || !okSegment(owner) || !okSegment(repo) || !Number.isSafeInteger(number) || number < 1) return null;
  return { owner, repo, number };
}

export const refKey = (r: PrRef): string => `${r.owner}/${r.repo}#${r.number}`.toLowerCase();

export const sameRef = (a: PrRef, b: PrRef): boolean => refKey(a) === refKey(b);
