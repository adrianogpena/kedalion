import { isIPv4, isIPv6 } from "node:net";
import { AppError } from "@kedalion/contract";
import type { DataVariable } from "@kedalion/contract/data-store";

const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
export const MAX_HOSTS = 50;

const badHost = () => new AppError("invalid", "badHost", "Use host or host:port; a wildcard may only start the name as *.");

export interface HostEntry {
  wildcard: boolean;
  host: string;
  /** null: any port. */
  port: number | null;
}

function validHostname(h: string): boolean {
  if (h.length < 1 || h.length > 253) return false;
  if (/^[\d.]+$/.test(h)) return isIPv4(h);
  return h.split(".").every((l) => LABEL.test(l));
}

/** Parses one `host[:port]` entry (lower-cased); null when invalid. */
export function parseHostEntry(raw: string): HostEntry | null {
  let text = raw.trim().toLowerCase();
  if (!text) return null;
  let wildcard = false;
  if (text.startsWith("*.")) {
    wildcard = true;
    text = text.slice(2);
  }
  let host: string;
  let portText: string | undefined;
  if (text.startsWith("[")) {
    const end = text.indexOf("]");
    if (end < 0 || wildcard) return null;
    host = text.slice(1, end);
    const rest = text.slice(end + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) return null;
      portText = rest.slice(1);
    }
    if (!isIPv6(host)) return null;
  } else {
    const parts = text.split(":");
    if (parts.length > 2) return null;
    host = parts[0]!;
    portText = parts[1];
    if (!validHostname(host)) return null;
    if (wildcard && isIPv4(host)) return null;
  }
  let port: number | null = null;
  if (portText !== undefined) {
    if (!/^\d{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  }
  return { wildcard, host, port };
}

const entryText = (e: HostEntry) => `${e.wildcard ? "*." : ""}${e.host.includes(":") ? `[${e.host}]` : e.host}${e.port === null ? "" : `:${e.port}`}`;

/** Validates and normalises a host list (stored lower-case); throws the first error. */
export function validateHosts(list: string[]): string[] {
  if (list.length > MAX_HOSTS) throw new AppError("invalid", "tooManyHosts", "An environment may list at most 50 hosts.");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const e = parseHostEntry(raw);
    if (!e) throw badHost();
    const text = entryText(e);
    if (seen.has(text)) throw new AppError("invalid", "duplicateHost", "This host is already listed.");
    seen.add(text);
    out.push(text);
  }
  return out;
}

const BASE_NAMES = ["baseUrl", "base_url", "url", "host"];

/** The host (with the written port) of the first base-URL variable whose value is an http(s) URL. */
export function baseUrlHost(vars: Pick<DataVariable, "name" | "value" | "secret">[]): string | undefined {
  for (const v of vars) {
    if (!BASE_NAMES.includes(v.name) || v.secret) continue;
    try {
      const u = new URL(v.value);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      const m = /^https?:\/\/(?:[^/?#@]*@)?([^/?#]+)/i.exec(v.value.trim());
      return (m?.[1] ?? u.host).toLowerCase();
    } catch {}
  }
  return undefined;
}

export function defaultHosts(vars: Pick<DataVariable, "name" | "value" | "secret">[]): string[] {
  const h = baseUrlHost(vars);
  if (!h) return [];
  const e = parseHostEntry(h);
  return e ? [entryText(e)] : [];
}

/** Whether a stored host list allows a URL (an entry without a port allows any port; the scheme default counts as written). */
export function urlHostAllowed(hosts: string[], url: string | URL): boolean {
  let u: URL;
  try {
    u = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  for (const raw of hosts) {
    const e = parseHostEntry(raw);
    if (!e) continue;
    if (e.port !== null && e.port !== port) continue;
    if (e.wildcard ? host.endsWith(`.${e.host}`) : host === e.host) return true;
  }
  return false;
}
