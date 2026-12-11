import { cleanConfig } from "../base/config";
import type { DashboardSource } from "../types";

const NAME = /^[a-z0-9-]+$/;
const RESERVED_IDS = new Set(["connections", "layouts", "presets"]);

/** Checks ids (regex, reserved, duplicates) and action and stream names; returns the flat list. */
export function assembleSources(lists: readonly (readonly DashboardSource[])[]): DashboardSource[] {
  const out: DashboardSource[] = [];
  const ids = new Set<string>();
  for (const list of lists) {
    for (const s of list) {
      if (typeof s.id !== "string" || !NAME.test(s.id) || RESERVED_IDS.has(s.id) || ids.has(s.id)) {
        throw new Error(`Invalid or duplicate dashboard source id: ${s.id}`);
      }
      ids.add(s.id);
      const names = new Set<string>();
      for (const name of [...Object.keys(s.actions ?? {}), ...Object.keys(s.streams ?? {})]) {
        if (!NAME.test(name) || name === "refresh" || names.has(name)) {
          throw new Error(`Invalid dashboard action or stream name: ${s.id}/${name}`);
        }
        names.add(name);
      }
      out.push(s);
    }
  }
  return out;
}

/** Config of a source: generic cleaning, then `normalise`. */
export function cleanSourceConfig(source: DashboardSource, raw: unknown): Record<string, unknown> {
  const cleaned = cleanConfig(source.fields, raw);
  if (!source.normalise) return cleaned;
  try {
    return source.normalise(cleaned);
  } catch {
    return cleaned;
  }
}
