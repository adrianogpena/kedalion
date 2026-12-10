import { AppError } from "@kedalion/contract";

const OWN_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
export const MIN_ECHO_SECRET = 6;

export function effectivePort(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
}

/** Kedalion's own address: a loopback host on the running server's port. */
export function isOwnOrigin(url: URL, ownOrigin: string): boolean {
  if (!OWN_HOSTS.has(url.hostname.toLowerCase())) return false;
  let own: URL;
  try {
    own = new URL(ownOrigin);
  } catch {
    return false;
  }
  return effectivePort(url) === effectivePort(own);
}

export function ownOriginRefused(): AppError {
  return new AppError("forbidden", "own_origin_refused", "own_origin_refused: requests to Kedalion's own address are refused.");
}

/** `host[:port]` entry (lower-case; a leading `*.` matches subdomains) against a URL. */
export function hostAllowed(hosts: string[], url: URL): boolean {
  const host = url.hostname.toLowerCase();
  const port = effectivePort(url);
  return hosts.some((raw) => {
    const entry = raw.trim().toLowerCase();
    const m = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(entry);
    if (!m) return false;
    const name = m[1]!;
    if (m[2] !== undefined && Number(m[2]) !== port) return false;
    if (name.startsWith("*.")) return host.endsWith(name.slice(1)) && host.length > name.length - 1;
    return host === name;
  });
}

export function secretHostRefused(secret: string, url: URL): AppError {
  return new AppError(
    "forbidden",
    "secret_host_not_allowed",
    `secret_host_not_allowed: secret {{${secret}}} is not allowed for host ${url.host}; ask the user to add it to the environment's hosts.`,
    null,
    { name: secret, host: url.host },
  );
}

/** Throws unless every used secret may go to `url`. */
export function checkSecretHost(hosts: string[], secrets: string[], url: URL): void {
  if (secrets.length > 0 && !hostAllowed(hosts, url)) throw secretHostRefused(secrets[0]!, url);
}

/** Secret values of 6 or more characters replaced by `{{name}}`. */
export function redactEcho(text: string, values: Map<string, string>): string {
  let out = text;
  for (const [name, value] of [...values].sort((a, b) => b[1].length - a[1].length)) {
    if (value.length >= MIN_ECHO_SECRET && out.includes(value)) out = out.split(value).join(`{{${name}}}`);
  }
  return out;
}
