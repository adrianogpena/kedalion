import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { coreTopics, type GroupShape, type RouteDef, type ToolDef, type TopicDef } from "@kedalion/contract";
import type { ConfigStore } from "./config-store";
import type { Confirm } from "./confirm";
import type { ContextSlots, CoreContext, Unsubscribe } from "./context";
import type { RouteImpl } from "./http";
import type { ModuleLog } from "./log";
import { MIGRATION_ORDER } from "./migration-order";
import type { Db, Migration, VaultPort } from "./ports";

// biome-ignore lint: a module holds tools of any context and input type
export type AnyTool = ToolDef<any, any>;

/** What `start` gets: one object with everything a module needs after boot built the context. */
export interface ModuleContext {
  ctx: CoreContext;
  db: Db;
  home: string;
  config: ConfigStore & { onChange(cb: (keys: string[]) => void): Unsubscribe };
  topics: {
    publish(name: string, data: unknown): void;
    /** Page subscribers of a topic; absent outside the app. */
    subscriberCount?(name: string): number;
    /** Server-side listener of a topic; absent outside the app. */
    on?(name: string, cb: (data: unknown) => void): Unsubscribe;
  };
  /** Issues the one-time socket tickets; absent outside the app. */
  tickets?: { issue(): string };
  vault: Pick<VaultPort, "get" | "set" | "remove">;
  /** Logger of the module being started (`log(id)`). */
  log: ModuleLog;
  confirm: Confirm;
  registry: Registry;
  /** Fills the context slots (`files.registerRoot`, `subscribe`, extra `stores`). */
  fill(slots: ContextSlots): void;
}

export type ModuleStart = (mctx: ModuleContext) => void | Promise<void>;

export interface ModuleDef {
  readonly __kedalionModule: true;
  readonly id: string;
  readonly routes: RouteImpl[];
  readonly topics: TopicDef[];
  readonly settings: GroupShape;
  readonly migrations: Migration[];
  readonly tools: AnyTool[];
  readonly workers: Record<string, unknown>;
  /** Called once at boot, in registry order, after the context exists and before the server reports ready. */
  readonly start?: ModuleStart;
  readonly quitGuard?: () => string | undefined | Promise<string | undefined>;
  readonly onQuit?: () => void | Promise<void>;
  readonly restore?: (ctx: unknown) => void | Promise<void>;
  readonly launchers: unknown[];
  readonly sources: unknown[];
}

export type ModuleInput = Partial<Omit<ModuleDef, "__kedalionModule" | "id">> & { id: string };

/** One call per module, in one file per module (`src/module.ts` or `src/modules/<id>.ts`). */
export function defineModule(def: ModuleInput): ModuleDef {
  if (!/^[a-z][a-zA-Z0-9-]*$/.test(def.id)) throw new Error(`Invalid module id: ${def.id}`);
  for (const t of def.tools ?? []) {
    if (typeof t.annotations?.readOnlyHint !== "boolean") {
      throw new Error(`Tool ${t.name} of module ${def.id} needs an explicit readOnlyHint`);
    }
  }
  return {
    __kedalionModule: true,
    id: def.id,
    routes: def.routes ?? [],
    topics: def.topics ?? [],
    settings: def.settings ?? {},
    migrations: def.migrations ?? [],
    tools: def.tools ?? [],
    workers: def.workers ?? {},
    start: def.start,
    quitGuard: def.quitGuard,
    onQuit: def.onQuit,
    restore: def.restore,
    launchers: def.launchers ?? [],
    sources: def.sources ?? [],
  };
}

export const isModuleDef = (v: unknown): v is ModuleDef =>
  v !== null && typeof v === "object" && (v as { __kedalionModule?: unknown }).__kedalionModule === true;

export interface Registry {
  modules: ModuleDef[];
  routes: RouteImpl[];
  topics: TopicDef[];
  migrations: Migration[];
  tools: AnyTool[];
  settings: GroupShape;
}

/** Assembles routes, topics, migrations, tools and settings; a duplicate id, key or name is a startup error. */
export function createRegistry(modules: ModuleDef[]): Registry {
  const ids = new Set<string>();
  const routePaths = new Set<string>();
  const routeIds = new Set<string>();
  const topicNames = new Set<string>();
  const toolNames = new Set<string>();
  const out: Registry = { modules, routes: [], topics: [...coreTopics], migrations: [], tools: [], settings: {} };
  for (const t of coreTopics) topicNames.add(t.name);
  const once = (set: Set<string>, what: string, key: string, owner: string) => {
    if (set.has(key)) throw new Error(`Duplicate ${what} ${key} (module ${owner})`);
    set.add(key);
  };
  for (const m of modules) {
    once(ids, "module id", m.id, m.id);
    for (const r of m.routes) {
      once(routeIds, "route id", r.def.id, m.id);
      once(routePaths, "route key", r.def.path, m.id);
      out.routes.push(r);
    }
    for (const t of m.topics) {
      once(topicNames, "topic", t.name, m.id);
      out.topics.push(t);
    }
    for (const t of m.tools) {
      once(toolNames, "tool", t.name, m.id);
      out.tools.push(t);
    }
    for (const [group, shape] of Object.entries(m.settings)) {
      if (group in out.settings) throw new Error(`Duplicate settings group ${group} (module ${m.id})`);
      out.settings[group] = shape;
    }
    for (const mig of m.migrations) {
      if (!(MIGRATION_ORDER as readonly string[]).includes(mig.owner)) {
        throw new Error(`Migration owner ${mig.owner} (module ${m.id}) is not in MIGRATION_ORDER`);
      }
    }
    out.migrations.push(...m.migrations);
  }
  const rank = (owner: string) => (MIGRATION_ORDER as readonly string[]).indexOf(owner);
  out.migrations = out.migrations
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m.owner) - rank(b.m.owner) || a.i - b.i)
    .map((x) => x.m);
  return out;
}

export interface Manifest {
  routes: string[];
  topics: string[];
  tools: { name: string; readOnlyHint: boolean | undefined }[];
}

export function buildManifest(reg: Pick<Registry, "routes" | "topics" | "tools">): Manifest {
  const sort = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    routes: reg.routes.map((r) => (r.def as RouteDef).id).sort(sort),
    topics: reg.topics.map((t) => t.name).sort(sort),
    tools: reg.tools
      .map((t) => ({ name: t.name, readOnlyHint: t.annotations?.readOnlyHint as boolean | undefined }))
      .sort((a, b) => sort(a.name, b.name)),
  };
}

export const GENERATED_HEADER = "// Generated by scripts/gen-client.ts. Do not edit; run `bun scripts/gen-client.ts`.\n";

export function renderClient(m: Manifest): string {
  const list = (name: string, items: string[]) =>
    `export const ${name} = [\n${items.map((i) => `  ${JSON.stringify(i)},\n`).join("")}] as const;\n`;
  const tools = m.tools
    .map((t) => `  { name: ${JSON.stringify(t.name)}, readOnlyHint: ${String(t.readOnlyHint)} },\n`)
    .join("");
  return `${GENERATED_HEADER}${list("routeIds", m.routes)}${list("topicNames", m.topics)}export const toolList = [\n${tools}] as const;\n`;
}

function section(source: string, name: string): string {
  const start = source.indexOf(`export const ${name} = [`);
  if (start < 0) return "";
  const end = source.indexOf("] as const;", start);
  return end < 0 ? "" : source.slice(start, end);
}

/** Errors when the generated list misses a declared route, topic or tool, or a tool has no readOnlyHint decision. */
export function checkManifest(m: Manifest, generated: string): string[] {
  const errors: string[] = [];
  const routes = section(generated, "routeIds");
  const topics = section(generated, "topicNames");
  const tools = section(generated, "toolList");
  for (const r of m.routes) if (!routes.includes(`  ${JSON.stringify(r)},\n`)) errors.push(`route ${r} is missing from the generated client list`);
  for (const t of m.topics) if (!topics.includes(`  ${JSON.stringify(t)},\n`)) errors.push(`topic ${t} is missing from the generated client list`);
  for (const t of m.tools) {
    if (typeof t.readOnlyHint !== "boolean") {
      errors.push(`tool ${t.name} has no readOnlyHint decision`);
      continue;
    }
    const line = `  { name: ${JSON.stringify(t.name)}, readOnlyHint: ${t.readOnlyHint} },\n`;
    if (!tools.includes(line)) errors.push(`tool ${t.name} (readOnlyHint ${t.readOnlyHint}) is missing from the generated client list`);
  }
  if (errors.length === 0 && generated !== renderClient(m)) {
    errors.push("the generated client list is out of date; run bun scripts/gen-client.ts");
  }
  return errors;
}

// Finds the module files: packages/<pkg>/src/module.ts and packages/<pkg>/src/modules/<id>.ts.
export function moduleFiles(root: string): string[] {
  const out: string[] = [];
  const pkgs = join(root, "packages");
  if (!existsSync(pkgs)) return out;
  for (const p of readdirSync(pkgs).sort()) {
    const single = join(pkgs, p, "src", "module.ts");
    if (existsSync(single)) out.push(single);
    const dir = join(pkgs, p, "src", "modules");
    if (existsSync(dir)) {
      for (const f of readdirSync(dir).sort()) if (f.endsWith(".ts") && !f.endsWith(".test.ts")) out.push(join(dir, f));
    }
  }
  return out;
}

export async function discoverModules(root: string): Promise<ModuleDef[]> {
  const found: ModuleDef[] = [];
  for (const file of moduleFiles(root)) {
    const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const v of Object.values(mod)) if (isModuleDef(v)) found.push(v);
  }
  return found;
}

export const GENERATED_CLIENT = join("packages", "core", "src", "generated", "client.ts");
