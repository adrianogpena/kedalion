import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { dashboardInvalid } from "../base/errors";
import type { ConnectionStore } from "../types";

const connection = z.strictObject({
  id: z.string(),
  type: z.enum(["github", "jira", "todoist"]),
  name: z.string(),
  baseUrl: z.string(),
  user: z.string().optional(),
  hasToken: z.boolean(),
});
const idInput = z.strictObject({ id: z.string().optional() });

export const connectionsListRoute = route({ id: "dashboard.connections.list", input: z.strictObject({}), output: z.array(connection) });
export const connectionsSaveRoute = route({
  id: "dashboard.connections.save",
  input: z.strictObject({
    id: z.string().optional(),
    type: z.unknown().optional(),
    name: z.unknown().optional(),
    baseUrl: z.unknown().optional(),
    user: z.unknown().optional(),
    token: z.unknown().optional(),
    clearToken: z.boolean().optional(),
  }),
  output: connection,
});
export const connectionsDeleteRoute = route({ id: "dashboard.connections.delete", input: idInput, output: z.strictObject({ ok: z.literal(true) }) });
export const connectionsTestRoute = route({
  id: "dashboard.connections.test",
  input: idInput,
  output: z.union([
    z.strictObject({ ok: z.literal(true), user: z.string().optional() }),
    z.strictObject({ ok: z.literal(false), error: z.strictObject({ code: z.string(), message: z.string() }) }),
  ]),
});

const idOf = (v: unknown): string => {
  if (typeof v !== "string" || !v) throw dashboardInvalid("No connection was specified.");
  return v;
};

/** `dashboard.connections.list|save|delete|test`. */
export function connectionRoutes(store: () => ConnectionStore): RouteImpl[] {
  return [
    { def: connectionsListRoute, handler: () => store().list() },
    {
      def: connectionsSaveRoute,
      handler: (i: { id?: string; clearToken?: boolean } & Record<string, unknown>) => {
        const { id, ...rest } = i;
        return store().save({ ...rest, ...(id === undefined ? {} : { id: idOf(id) }) });
      },
    },
    {
      def: connectionsDeleteRoute,
      handler: async (i: { id?: string }) => {
        await store().remove(idOf(i.id));
        return { ok: true as const };
      },
    },
    { def: connectionsTestRoute, handler: (i: { id?: string }, c: { signal?: AbortSignal }) => store().test(idOf(i.id), c?.signal) },
  ];
}
