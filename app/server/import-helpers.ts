// g17: what the importer needs from the module packages (store imports none of them).
// Spec: import.md L14-32 (rules: strict schema, wildcard filter, per-item drops), L128-131 (approvals).
import { buildConfigSchema, readMeta } from "@kedalion/contract";
import { builtinRules, hashKey } from "@kedalion/core";
import { cleanConfig } from "@kedalion/dashboard/base/config";
import { dashboardKinds } from "@kedalion/dashboard/ext/g19";
import type { ImportHelpers } from "@kedalion/store/import/types";
import type { App } from "./types";

interface ZodLike {
  _zod: { def: { type: string; innerType?: ZodLike } };
  shape?: Record<string, ZodLike>;
}

function unwrap(schema: ZodLike): ZodLike {
  let s = schema;
  for (let i = 0; i < 8; i++) {
    const t = s._zod.def.type;
    if ((t === "default" || t === "prefault" || t === "optional" || t === "nonoptional") && s._zod.def.innerType) s = s._zod.def.innerType;
    else break;
  }
  return s;
}

function collectKeys(shape: Record<string, ZodLike>, prefix: string, out: string[]): void {
  for (const [name, raw] of Object.entries(shape)) {
    const key = prefix ? `${prefix}.${name}` : name;
    const inner = unwrap(raw);
    const isGroup = inner._zod.def.type === "object" && inner.shape !== undefined && readMeta(raw as never) === undefined;
    if (isGroup) collectKeys(inner.shape!, key, out);
    else out.push(key);
  }
}

export function createImportHelpers(app: App): ImportHelpers {
  const schema = buildConfigSchema(app.registry.settings);
  return {
    parseConfig(value) {
      const r = schema.safeParse(value);
      if (r.success) return { ok: true, value: r.data as Record<string, unknown> };
      const issues: { path: string; message: string }[] = [];
      for (const issue of r.error.issues) {
        const base = issue.path.map(String);
        if (issue.code === "unrecognized_keys") for (const k of issue.keys) issues.push({ path: [...base, k].join("."), message: issue.message });
        else issues.push({ path: base.join("."), message: issue.message });
      }
      return { ok: false, issues };
    },
    configKeys() {
      const out: string[] = [];
      collectKeys(schema.shape as unknown as Record<string, ZodLike>, "", out);
      return out;
    },
    panel(kind) {
      const k = dashboardKinds().find((p) => p.id === kind);
      if (!k) return undefined;
      return {
        clean: (config) => cleanConfig(k.fields, config),
        secretKeys: k.fields.filter((f) => f.secret).map((f) => f.key),
      };
    },
    approvalHashes(config) {
      const keys = new Set<string>();
      for (const rule of builtinRules) for (const e of rule(config)) keys.add(e.key);
      return [...keys].map(hashKey);
    },
  };
}
