import { appGroups, readMeta, type GroupShape } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";

export interface SettingsField {
  key: string;
  label: string;
  default: unknown;
  needsRestart: boolean;
  schema: Record<string, unknown>;
}

export interface SettingsGroupOut {
  name: string;
  fields: SettingsField[];
}

type Def = { type?: string; innerType?: z.ZodType; shape?: Record<string, z.ZodType> };
const defOf = (s: z.ZodType): Def => (s as unknown as { _zod: { def: Def } })._zod.def;

function unwrap(s: z.ZodType): z.ZodType {
  let cur = s;
  for (let i = 0; i < 8; i++) {
    const d = defOf(cur);
    if (d.innerType && d.type !== "object" && !readMeta(cur)) cur = d.innerType;
    else break;
  }
  return cur;
}

function collect(prefix: string, shape: Record<string, z.ZodType>, out: SettingsField[]): void {
  for (const [name, field] of Object.entries(shape)) {
    const key = `${prefix}.${name}`;
    const meta = readMeta(field);
    if (meta) {
      out.push({
        key,
        label: meta.label,
        default: meta.default,
        needsRestart: meta.needsRestart,
        schema: z.toJSONSchema(field, { unrepresentable: "any", io: "output" }) as Record<string, unknown>,
      });
      continue;
    }
    const inner = unwrap(field);
    const d = defOf(inner);
    if (d.type === "object" && d.shape) collect(key, d.shape, out);
  }
}

/** Every settings group of the core config and the registered modules, nested groups as dotted keys. */
export function buildSettingsSchema(modules: GroupShape): { groups: SettingsGroupOut[] } {
  const groups: SettingsGroupOut[] = [];
  for (const [name, g] of Object.entries({ ...appGroups, ...modules })) {
    const fields: SettingsField[] = [];
    collect(name, defOf(g).shape ?? {}, fields);
    groups.push({ name, fields });
  }
  return { groups };
}
