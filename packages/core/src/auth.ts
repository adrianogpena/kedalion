import { timingSafeEqual } from "node:crypto";

export const TOKEN_HEADER = "x-kedalion-token";
export const CODE_TTL_MS = 60_000;
export const TICKET_TTL_MS = 30_000;
export const MAX_OUTSTANDING = 32;

export const AUTH_MSG = {
  invalidToken: "This session has ended. Open Kedalion again.",
  invalidCode: "This link has already been used or has expired. Open the app again.",
  invalidTicket: "Invalid or expired socket ticket.",
  badOrigin: "Request from a foreign origin.",
  forbiddenHost: "Forbidden host",
} as const;

export function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Equal length first, then a constant-time compare. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

const HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

export function hostAllowed(host: string | null): boolean {
  return host !== null && HOST_RE.test(host);
}

export interface OriginRules {
  port: number;
  dev?: boolean;
  devOrigins?: string[];
  /** The preview iframe of `/api/fs/view/*` is sandboxed and sends `Origin: null`. */
  allowNull?: boolean;
}

/** No Origin header passes (curl, same-origin GET). */
export function originAllowed(origin: string | null, rules: OriginRules): boolean {
  if (origin === null) return true;
  if (origin === "null") return rules.allowNull === true;
  const own = [`http://127.0.0.1:${rules.port}`, `http://localhost:${rules.port}`, `http://[::1]:${rules.port}`];
  if (own.includes(origin)) return true;
  return rules.dev === true && (rules.devOrigins ?? []).includes(origin);
}

/** Keys ending `/*` match a prefix; other keys match exactly. Returns the matching key. */
export function matchKey(keys: Iterable<string>, path: string): string | undefined {
  for (const key of keys) {
    if (key.endsWith("/*")) {
      if (path.startsWith(key.slice(0, -1))) return key;
    } else if (key === path) return key;
  }
  return undefined;
}

export interface AuthOptions {
  dev?: boolean;
  now?: () => number;
  random?: (bytes: number) => string;
}

interface Expiring {
  expires: number;
}

export interface Auth {
  readonly token: string;
  checkToken(header: string | null): boolean;
  issueCode(): string;
  /** Dev only: the first code, which never expires and can be redeemed repeatedly; undefined otherwise. */
  reusableCode(): string | undefined;
  exchangeCode(code: string): string | undefined;
  issueTicket(): string;
  peekTicket(ticket: string | null): boolean;
  consumeTicket(ticket: string | null): boolean;
}

export function createAuth(opts: AuthOptions = {}): Auth {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? randomHex;
  const token = random(24);
  const codes = new Map<string, Expiring>();
  const tickets = new Map<string, Expiring>();
  let firstCode: string | undefined;
  let issuedAny = false;

  const add = (map: Map<string, Expiring>, value: string, ttl: number) => {
    map.set(value, { expires: now() + ttl });
    while (map.size > MAX_OUTSTANDING) {
      const oldest = [...map.keys()].find((k) => k !== firstCode);
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const take = (map: Map<string, Expiring>, value: string, consume: boolean): boolean => {
    const entry = map.get(value);
    if (!entry) return false;
    if (value !== firstCode || !opts.dev) {
      if (entry.expires < now()) {
        map.delete(value);
        return false;
      }
    }
    if (consume && !(opts.dev && value === firstCode)) map.delete(value);
    return true;
  };

  return {
    token,
    checkToken: (header) => header !== null && safeEqual(header, token),
    issueCode() {
      const code = random(16);
      if (!issuedAny) {
        issuedAny = true;
        if (opts.dev) firstCode = code;
      }
      add(codes, code, CODE_TTL_MS);
      return code;
    },
    reusableCode: () => (opts.dev ? firstCode : undefined),
    exchangeCode: (code) => (take(codes, code, true) ? token : undefined),
    issueTicket() {
      const t = random(16);
      add(tickets, t, TICKET_TTL_MS);
      return t;
    },
    peekTicket: (t) => t !== null && take(tickets, t, false),
    consumeTicket: (t) => t !== null && take(tickets, t, true),
  };
}
