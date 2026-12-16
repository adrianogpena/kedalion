import { route } from "@kedalion/contract";
import { late, type ModuleContext, type RouteImpl } from "@kedalion/core";
import { kubectl } from "@kedalion/kube";
import { MCP_SERVERS } from "@kedalion/mcp/config";
import { z } from "zod";
import type { DataAdmin, DefaultEntry } from "./store";

export interface DataDeps {
  mctx: ModuleContext;
  store: DataAdmin;
}

/** Set in `start`; g15 and g17 routes read the same instance. */
export const dataDeps = late<DataDeps>("data module");

const rec = z.looseObject({});
const idIn = z.strictObject({ id: z.string().min(1).max(64) });
const okOut = z.strictObject({ ok: z.literal(true) });
const testOut = z.union([
  z.strictObject({ ok: z.literal(true), message: z.string() }),
  z.strictObject({ ok: z.literal(false), code: z.string(), message: z.string() }),
]);
const kind = z.enum(["sql", "http"]);
const source = z.enum(["ui", "mcp"]);

export const connectionsListRoute = route({
  id: "data.connections.list",
  input: z.strictObject({}),
  output: z.strictObject({ connections: z.array(rec) }),
});
export const connectionsSaveRoute = route({
  id: "data.connections.save",
  input: z.strictObject({
    id: z.string().max(64).optional(),
    name: z.string().max(1000),
    url: z.string().max(1000),
    user: z.string().max(1000),
    password: z.string().max(5000).optional(),
    readOnlyAccount: z.boolean().optional(),
  }),
  output: rec,
});
export const connectionsDefaultRoute = route({
  id: "data.connections.default",
  input: z.strictObject({ id: z.string().min(1).max(64).nullable() }),
  output: okOut,
});
export const connectionsDeleteRoute = route({ id: "data.connections.delete", input: idIn, output: okOut });

const varIn = z.strictObject({
  name: z.string().max(1000),
  from: z.string().max(1000).optional(),
  value: z.string().max(20000).optional(),
  secret: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export const environmentsListRoute = route({
  id: "data.environments.list",
  input: z.strictObject({}),
  output: z.strictObject({ environments: z.array(rec) }),
});
export const environmentsSaveRoute = route({
  id: "data.environments.save",
  input: z.strictObject({
    id: z.string().max(64).optional(),
    name: z.string().max(1000),
    hosts: z.array(z.string().max(500)).max(1000).optional(),
    vars: z.array(varIn).max(1000),
  }),
  output: rec,
});
export const environmentsDeleteRoute = route({ id: "data.environments.delete", input: idIn, output: okOut });
export const environmentsTestRoute = route({ id: "data.environments.test", input: idIn, output: testOut });

export const defaultsListRoute = route({
  id: "data.defaults.list",
  input: z.strictObject({}),
  output: z.strictObject({ defaults: z.array(rec) }),
});
export const defaultsSaveRoute = route({
  id: "data.defaults.save",
  input: z.strictObject({
    projectId: z.string().min(1).max(64),
    connection: z.string().max(64).nullable().optional(),
    environment: z.string().max(64).nullable().optional(),
    kubeContext: z.string().max(500).nullable().optional(),
    kubeNamespace: z.string().max(500).nullable().optional(),
  }),
  output: rec,
});

/** Suggestions for the Kube context field; empty when kubectl is missing or fails. */
export const defaultsContextsRoute = route({
  id: "data.defaults.contexts",
  input: z.strictObject({}),
  output: z.strictObject({ contexts: z.array(z.string()) }),
});

export const logListRoute = route({
  id: "data.log.list",
  input: z.strictObject({ kind, source }),
  output: z.strictObject({ rows: z.array(rec) }),
});
export const logFilterRoute = route({
  id: "data.log.filter",
  input: z.strictObject({
    kind,
    source,
    text: z.string().max(1000).optional(),
    connectionId: z.string().max(64).optional(),
    environment: z.string().max(200).optional(),
  }),
  output: z.strictObject({ rows: z.array(rec) }),
});
export const logDeleteRoute = route({
  id: "data.log.delete",
  input: z.strictObject({ kind, ids: z.array(z.number().int()).max(2000) }),
  output: z.strictObject({ deleted: z.number() }),
});
export const logClearRoute = route({
  id: "data.log.clear",
  input: z.strictObject({ kind, source: source.optional() }),
  output: z.strictObject({ deleted: z.number() }),
});

export const mcpStatusRoute = route({
  id: "data.mcp.status",
  input: z.strictObject({}),
  output: z.strictObject({
    servers: z.array(z.strictObject({ key: z.string(), url: z.string(), tools: z.array(z.strictObject({ name: z.string(), calls: z.number() })) })),
  }),
});
export const vaultStatusRoute = route({
  id: "data.vault.status",
  input: z.strictObject({}),
  output: z.strictObject({ available: z.boolean() }),
});

export const dataRouteDefs = [
  connectionsListRoute,
  connectionsSaveRoute,
  connectionsDeleteRoute,
  connectionsDefaultRoute,
  environmentsListRoute,
  environmentsSaveRoute,
  environmentsDeleteRoute,
  environmentsTestRoute,
  defaultsListRoute,
  defaultsSaveRoute,
  defaultsContextsRoute,
  logListRoute,
  logFilterRoute,
  logDeleteRoute,
  logClearRoute,
  mcpStatusRoute,
  vaultStatusRoute,
] as const;

const d = () => dataDeps.get();

async function projectEntries(): Promise<{ id: string; name: string; path: string }[]> {
  return (await d().mctx.ctx.stores.projects.list()).map((p) => ({ id: p.id, name: p.name, path: p.path }));
}

async function defaultEntries(): Promise<DefaultEntry[]> {
  return d().store.defaultEntries(await projectEntries());
}

/** Adds the session title of Claude's rows. */
function withSession<T extends { caller: string }>(rows: T[]): (T & { session?: string })[] {
  const launches = d().mctx.ctx.stores.launches;
  return rows.map((r) => {
    const session = r.caller ? launches?.titleOf?.(r.caller) : undefined;
    return session ? { ...r, session } : r;
  });
}

/** MCP status: tools per server (module `browser` -> `kedalion-browser`, all others -> `kedalion-data`) with call counts. */
export function mcpStatusView(mctx: ModuleContext) {
  const calls = new Map(
    mctx.db.all<{ tool: string; n: number }>("select tool, count(*) as n from tool_call group by tool").map((r) => [r.tool, r.n] as const),
  );
  const names: Record<string, string[]> = { [MCP_SERVERS.data]: [], [MCP_SERVERS.browser]: [] };
  for (const m of mctx.registry.modules) {
    const key = m.id === "browser" ? MCP_SERVERS.browser : MCP_SERVERS.data;
    for (const t of m.tools) names[key]!.push(t.name);
  }
  const origin = mctx.ctx.origin();
  return {
    servers: [MCP_SERVERS.data, MCP_SERVERS.browser].map((key) => ({
      key,
      url: `${origin}/mcp/${key === MCP_SERVERS.browser ? "browser" : "data"}`,
      tools: names[key]!.map((name) => ({ name, calls: calls.get(name) ?? 0 })),
    })),
  };
}

/** Appended to by g15 (`data.connections.test`, `data.sql.*`) and g17 (`data.http.*`) in module.ts. */
export const dataRoutes: RouteImpl[] = [
  { def: connectionsListRoute, handler: () => ({ connections: d().store.connectionViews() }) },
  {
    def: connectionsDefaultRoute,
    handler: (i: { id: string | null }) => {
      d().store.setDefaultConnection(i.id);
      return { ok: true as const };
    },
  },
  { def: connectionsSaveRoute, handler: (i: never) => d().store.saveConnection(i) },
  {
    def: connectionsDeleteRoute,
    handler: async (i: { id: string }) => {
      await d().store.deleteConnection(i.id);
      return { ok: true as const };
    },
  },
  { def: environmentsListRoute, handler: async () => ({ environments: await d().store.environmentViews() }) },
  {
    def: environmentsSaveRoute,
    handler: async (i: never) => {
      const env = await d().store.saveEnvironment(i);
      d().mctx.topics.publish("environment.changed", { id: env.id });
      return env;
    },
  },
  {
    def: environmentsDeleteRoute,
    handler: async (i: { id: string }) => {
      const { mctx, store } = d();
      await store.deleteEnvironment(i.id);
      const curl = (mctx.config.get().explorer as { curlEnvironment?: unknown } | undefined)?.curlEnvironment;
      if (curl === i.id) await mctx.config.patch({ explorer: { curlEnvironment: "" } });
      mctx.topics.publish("environment.changed", { id: i.id });
      return { ok: true as const };
    },
  },
  { def: environmentsTestRoute, handler: (i: { id: string }) => d().store.testEnvironment(i.id) },
  { def: defaultsListRoute, handler: async () => ({ defaults: await defaultEntries() }) },
  {
    def: defaultsSaveRoute,
    handler: async (i: { projectId: string }) => {
      d().store.saveDefault(i, await projectEntries());
      const entry = (await defaultEntries()).find((e) => e.projectId === i.projectId);
      return entry ?? {};
    },
  },
  {
    def: defaultsContextsRoute,
    handler: async () => ({
      contexts: await kubectl(["config", "get-contexts", "-o", "name"], { timeout: 10_000 }).then(
        (t) => t.split("\n").map((s) => s.trim()).filter(Boolean),
        () => [],
      ),
    }),
  },
  { def: logListRoute, handler: (i: { kind: "sql" | "http"; source: "ui" | "mcp" }) => ({ rows: withSession(d().store.logList(i.kind, i.source)) }) },
  {
    def: logFilterRoute,
    handler: (i: { kind: "sql" | "http"; source: "ui" | "mcp"; text?: string; connectionId?: string; environment?: string }) => ({
      rows: withSession(d().store.logFilter(i.kind, i.source, i)),
    }),
  },
  { def: logDeleteRoute, handler: (i: { kind: "sql" | "http"; ids: number[] }) => ({ deleted: d().store.logDelete(i.kind, i.ids) }) },
  { def: logClearRoute, handler: (i: { kind: "sql" | "http"; source?: "ui" | "mcp" }) => ({ deleted: d().store.logClear(i.kind, i.source) }) },
  { def: mcpStatusRoute, handler: () => mcpStatusView(d().mctx) },
  { def: vaultStatusRoute, handler: async () => ({ available: await d().store.vaultAvailable() }) },
];

