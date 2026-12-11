import type { PanelConfig, PanelField } from "../types";
import { isHttpUrl } from "./columns";

export const TICKET_PATTERN_DEFAULT = "[A-Z][A-Z0-9]+-\\d+";
const VAULT_REF = /^[\w.:-]{1,200}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function validRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

function validDate(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = DATE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

const copy = (v: unknown): unknown => (Array.isArray(v) ? [...v] : v && typeof v === "object" ? { ...(v as object) } : v);

function cleanField(f: PanelField, v: unknown): unknown {
  const fallback = () => copy(f.default);
  if (f.secret) {
    const ref = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>).$vault : undefined;
    return typeof ref === "string" && VAULT_REF.test(ref) ? { $vault: ref } : "";
  }
  switch (f.type) {
    case "string":
    case "text":
    case "folder": {
      if (typeof v !== "string") return fallback();
      const max = f.maxLength ?? (f.type === "text" ? 4000 : f.type === "folder" ? 1000 : 200);
      if (v.length > max) return fallback();
      if (f.format === "regex" && !validRegex(v)) return fallback();
      if (f.format === "http-url" && v !== "" && !isHttpUrl(v)) return fallback();
      return v;
    }
    case "boolean":
      return typeof v === "boolean" ? v : fallback();
    case "enum":
      return (f.values ?? []).includes(v as string | number) ? v : fallback();
    case "number": {
      if (typeof v !== "number" || !Number.isFinite(v)) return fallback();
      let n = f.integer ? Math.round(v) : v;
      if (f.min !== undefined) n = Math.max(f.min, n);
      if (f.max !== undefined) n = Math.min(f.max, n);
      return n;
    }
    case "list": {
      if (!Array.isArray(v)) return fallback();
      const out: string[] = [];
      for (const item of v) {
        if (typeof item !== "string" || out.includes(item)) continue;
        if (f.values && !f.values.includes(item)) continue;
        out.push(item);
      }
      return out;
    }
    case "labels": {
      const items = Array.isArray(v) ? v : typeof v === "string" ? [v] : undefined;
      if (!items) return fallback();
      const out: string[] = [];
      for (const item of items) {
        if (typeof item !== "string") continue;
        const t = item.trim();
        if (!t || t.length > 100 || out.includes(t)) continue;
        out.push(t);
        if (out.length === 20) break;
      }
      return out;
    }
    case "date":
      return validDate(v) ? v : validDate(f.default) ? f.default : "";
  }
}

/** Generic cleaning of a raw config; never throws. Returns exactly the keys of `fields`. */
export function cleanConfig(fields: readonly PanelField[], raw: unknown): PanelConfig {
  const src: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: PanelConfig = {};
  for (const f of fields) {
    let v: unknown;
    for (const k of [f.key, ...(f.aliases ?? [])]) {
      if (Object.hasOwn(src, k) && src[k] !== undefined) {
        v = src[k];
        break;
      }
    }
    try {
      out[f.key] = v === undefined ? (f.secret ? "" : copy(f.default)) : cleanField(f, v);
    } catch {
      out[f.key] = f.secret ? "" : copy(f.default);
    }
  }
  return out;
}

/** The `notify` boolean field of a kind. */
export function notifyField(defaultOn: boolean, aliases?: readonly string[]): PanelField {
  return { key: "notify", type: "boolean", default: defaultOn, ...(aliases ? { aliases } : {}) };
}

/** The `ticketPattern` field; an invalid regex or over-length text reads as the default. */
export function ticketPatternField(): PanelField {
  return { key: "ticketPattern", type: "string", default: TICKET_PATTERN_DEFAULT, maxLength: 200, format: "regex" };
}
