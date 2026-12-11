import { z } from 'zod';

export const DEFAULT_BODY_CAP = 1_000_000;

export const streamEndLine = z.strictObject({ $end: z.literal(true) });
export const streamErrorLine = z.strictObject({
  $error: z.strictObject({
    kind: z.enum(['invalid', 'forbidden', 'notfound', 'internal']),
    code: z.string(),
    message: z.string(),
  }),
});
export type StreamEndLine = z.infer<typeof streamEndLine>;
export type StreamErrorLine = z.infer<typeof streamErrorLine>;

export type RouteDef<
  Id extends string = string,
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
  L extends z.ZodType | undefined = z.ZodType | undefined,
> = {
  id: Id;
  input: I;
  output: O;
  stream: L;
  bodyCap: number;
  unauthenticated?: { path: string };
  path: string;
};

export function route<
  const Id extends string,
  I extends z.ZodType,
  O extends z.ZodType,
  L extends z.ZodType | undefined = undefined,
>(def: {
  id: Id;
  input: I;
  output: O;
  stream?: L;
  bodyCap?: number;
  unauthenticated?: { path: string };
}): RouteDef<Id, I, O, L> {
  if (!/^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z][a-zA-Z0-9-]*)*$/.test(def.id)) {
    throw new Error(`Invalid route id: ${def.id}`);
  }
  return {
    id: def.id,
    input: def.input,
    output: def.output,
    stream: def.stream as L,
    bodyCap: def.bodyCap ?? DEFAULT_BODY_CAP,
    unauthenticated: def.unauthenticated,
    path: def.unauthenticated?.path ?? `/api/${def.id}`,
  };
}

export type RouteTable<R extends { id: string; input: z.ZodType; output: z.ZodType; stream: unknown }> = {
  [K in R as K['id']]: {
    input: z.input<K['input']>;
    output: z.output<K['output']>;
    line: K['stream'] extends z.ZodType ? z.output<K['stream']> : never;
  };
};
