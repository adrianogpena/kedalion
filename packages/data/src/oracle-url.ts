import { isIPv6 } from "node:net";
import { AppError } from "@kedalion/contract";

export interface OracleUrl {
  /** What the driver takes: `host:port/service`, or a descriptor for a SID. */
  connectString: string;
  host: string;
  port: number;
  service?: string;
  sid?: string;
}

const MAX_URL = 300;
const DEFAULT_PORT = 1521;
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);
const IPV4ISH = /^[\d.]+$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const NAME = /^[A-Za-z0-9_.$#-]{1,128}$/;
const THIN = /^(?:jdbc:)?oracle:thin:@/i;
const PARTS = /^(\[[^\]]*\]|[^:/[\]]+)(?::(\d{1,5}))?(?:([/:])(.*))?$/;

export const badDbUrl = () => new AppError("invalid", "badDbUrl", "Use oracle:thin:@host:port/service.");

/** The host without brackets, or null. */
function validHost(text: string): string | null {
  if (text.startsWith("[")) {
    const inner = text.slice(1, -1);
    return isIPv6(inner) ? inner : null;
  }
  if (IPV4ISH.test(text)) return IPV4.test(text) ? text : null;
  return text.length <= 253 && HOSTNAME.test(text) ? text : null;
}

/**
 * Parses the Oracle URL forms people paste (data.md "Oracle connections and sessions"). Descriptors, TNS
 * aliases and query parameters are refused.
 */
export function parseOracleUrl(raw: unknown): OracleUrl {
  if (typeof raw !== "string") throw badDbUrl();
  let rest = raw.trim();
  if (!rest || rest.length > MAX_URL) throw badDbUrl();
  let prefixed = false;
  const thin = THIN.exec(rest);
  if (thin) {
    rest = rest.slice(thin[0].length);
    prefixed = true;
  } else if (rest.startsWith("@")) {
    rest = rest.slice(1);
    prefixed = true;
  }
  const slashes = rest.startsWith("//");
  if (slashes) rest = rest.slice(2);

  const m = PARTS.exec(rest);
  if (!m) throw badDbUrl();
  const [, hostPart, portText, sep, name] = m;
  if (!sep || !name || !NAME.test(name)) throw badDbUrl();
  const host = validHost(hostPart!);
  if (host === null) throw badDbUrl();
  const port = portText === undefined ? null : Number(portText);
  if (port !== null && (port < 1 || port > 65535)) throw badDbUrl();

  if (sep === ":") {
    if (port === null || slashes) throw badDbUrl();
    const connectString = `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))(CONNECT_DATA=(SID=${name})))`;
    return { connectString, host, port, sid: name };
  }
  if (port === null && prefixed && !slashes) throw badDbUrl();
  const p = port ?? DEFAULT_PORT;
  const hostText = host.includes(":") ? `[${host}]` : host;
  return { connectString: `${hostText}:${p}/${name}`, host, port: p, service: name };
}
