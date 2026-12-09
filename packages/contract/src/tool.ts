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
  const keys = Object.keys(t.input.shape).join(', ') || '(none)';
  const problems = r.error.issues
    .map((i) => {
      const p = i.path.join('.');
      if (i.code === 'unrecognized_keys') {
        return `unknown key ${i.keys.map((k) => `"${[...i.path, k].join('.')}"`).join(', ')}`;
      }
      return p ? `${p}: ${i.message}` : i.message;
    })
    .join('; ');
  return {
    ok: false,
    code: 'invalid_args',
    message: `Invalid arguments for ${t.name}: ${problems}. Valid keys: ${keys}.`,
  };
}
