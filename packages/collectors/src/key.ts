import { createHash } from "node:crypto";
import { AppError } from "@kedalion/contract";
import { SOURCE_ID } from "./source";

/** JSON with the keys of every object sorted, so equal configs give equal text. */
export function stableJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = norm(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

const isEmptyConfig = (c: unknown) =>
  c === undefined || c === null || (typeof c === "object" && !Array.isArray(c) && Object.keys(c as object).length === 0);

/** `<id>:<first 16 hex of the sha1 of the sorted-key JSON of the cleaned config>`, `<id>:-` without a config. */
export function sourceKey(id: string, cleanedConfig?: unknown): string {
  if (isEmptyConfig(cleanedConfig)) return `${id}:-`;
  return `${id}:${createHash("sha1").update(stableJson(cleanedConfig)).digest("hex").slice(0, 16)}`;
}

export type TopicForm =
  | { kind: "aggregate"; source: string }
  | { kind: "none"; source: string }
  | { kind: "hash"; source: string; key: string }
  | { kind: "json"; source: string; config: unknown };

/** `<id>:*`, `<id>:-`, `<id>:<16 hex>` or `<id>:{json}`. */
export function parseTopic(topic: string): TopicForm {
  const i = topic.indexOf(":");
  const source = i < 0 ? "" : topic.slice(0, i);
  const rest = i < 0 ? "" : topic.slice(i + 1);
  if (!SOURCE_ID.test(source) || rest === "") throw new AppError("invalid", "badTopic", `Invalid collector topic: ${topic}`);
  if (rest === "*") return { kind: "aggregate", source };
  if (rest === "-") return { kind: "none", source };
  if (/^[0-9a-f]{16}$/.test(rest)) return { kind: "hash", source, key: `${source}:${rest}` };
  if (rest.startsWith("{")) {
    try {
      return { kind: "json", source, config: JSON.parse(rest) };
    } catch {
      /* falls through */
    }
  }
  throw new AppError("invalid", "badTopic", `Invalid collector topic: ${topic}`);
}
