import { z } from 'zod';

export type ToolAnnotations = {
  readOnlyHint: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
};

export type ToolDef<Ctx, S extends z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  handler: (ctx: Ctx, args: z.output<S>) => unknown | Promise<unknown>;
  quitGuard?: (ctx: Ctx) => string | undefined | Promise<string | undefined>;
};

export function tool<Ctx, S extends z.ZodObject>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  handler: (ctx: Ctx, args: z.output<S>) => unknown | Promise<unknown>;
  quitGuard?: (ctx: Ctx) => string | undefined | Promise<string | undefined>;
}): ToolDef<Ctx, S> {
  if (typeof def.annotations.readOnlyHint !== 'boolean') {
    throw new Error(`Tool ${def.name} needs an explicit readOnlyHint`);
  }
  return { ...def, input: def.input.strict() as unknown as S };
}

export function toolJsonSchema(t: { input: z.ZodType }): Record<string, unknown> {
  return z.toJSONSchema(t.input) as Record<string, unknown>;
}

export type ValidateResult<A> =
  | { ok: true; args: A }
  | { ok: false; code: 'invalid_args'; message: string };

export function validateArgs<Ctx, S extends z.ZodObject>(
  t: ToolDef<Ctx, S>,
  args: unknown,
): ValidateResult<z.output<S>> {
  const r = t.input.safeParse(args ?? {});
  if (r.success) return { ok: true, args: r.data };
  const valid = Object.keys(t.input.shape).join(', ') || '(none)';
  const article = (w: string) => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`);
  const message = r.error.issues
    .map((i) => {
      const k = i.path.join('.');
      if (i.code === 'unrecognized_keys') {
        return `Unknown argument ${i.keys.map((x) => [...i.path, x].join('.')).join(', ')}. Valid: ${valid}`;
      }
      if (i.code === 'invalid_type') {
        const input = i.path.reduce<unknown>(
          (o, seg) => (o as Record<PropertyKey, unknown> | undefined)?.[seg],
          args ?? {},
        );
        return input === undefined ? `Missing argument: ${k}` : `Argument ${k} must be ${article(String(i.expected))}`;
      }
      if (i.code === 'invalid_value') return `Argument ${k} must be one of: ${i.values.map(String).join(', ')}`;
      return k ? `Argument ${k}: ${i.message}` : i.message;
    })
    .join('; ');
  return { ok: false, code: 'invalid_args', message };
}
