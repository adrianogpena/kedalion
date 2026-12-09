import { z } from 'zod';

export type SettingMeta<T = unknown> = {
  label: string;
  default: T;
  needsRestart: boolean;
};

export function setting<S extends z.ZodType>(
  schema: S,
  opts: { label: string; default: z.output<S>; needsRestart?: boolean },
) {
  const meta: SettingMeta<z.output<S>> = {
    label: opts.label,
    default: opts.default,
    needsRestart: opts.needsRestart ?? false,
  };
  return schema.default(opts.default as never).meta(meta);
}

export function settingsGroup<Shape extends z.ZodRawShape>(name: string, shape: Shape) {
  return z.strictObject(shape).meta({ label: name, group: name });
}

export function readMeta(schema: z.ZodType): SettingMeta | undefined {
  const m = z.globalRegistry.get(schema) as Partial<SettingMeta> | undefined;
  if (!m || typeof m.label !== 'string' || !('default' in m)) return undefined;
  return { label: m.label, default: m.default, needsRestart: m.needsRestart === true };
}
