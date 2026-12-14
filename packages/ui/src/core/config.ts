import { RpcError, rpc, type RouteShape } from "./rpc";
import { signal, type Signal } from "./signal";
import { connection } from "./internal";
import { onTopic, pageId } from "./socket";

export type SettingsField = {
  key: string;
  label: string;
  default: unknown;
  needsRestart: boolean;
  schema: Record<string, unknown>;
};
export type SettingsSchema = { groups: { name: string; fields: SettingsField[] }[] };

type Rec = Record<string, unknown>;
type Def<Id extends string, I, O> = RouteShape & {
  id: Id;
  input: { _zod: { input: I } };
  output: { _zod: { output: O } };
};
type ConfigGet = Def<"config.get", Rec, { config: Rec; error?: string }>;
type ConfigPatch = Def<"config.patch", { patch: Rec; page?: string }, { config: Rec }>;
type ConfigSchema = Def<"config.schema", Rec, SettingsSchema>;

export const config: Signal<Rec> = signal<Rec>({});
export const configError: Signal<string | undefined> = signal<string | undefined>(undefined);
export const schema: Signal<SettingsSchema> = signal<SettingsSchema>({ groups: [] });

let saveSeq = 0;
let schemaLoaded = false;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The path of a dotted key in `source`; a group may hold a dotted key of its own (`explorer` / `markdown.toc`). */
function pathOf(source: Rec, key: string): string[] {
  const parts = key.split(".");
  let cur: unknown = source;
  for (let i = 0; i < parts.length && isRec(cur); i++) {
    const rest = parts.slice(i).join(".");
    if (rest in cur) return [...parts.slice(0, i), rest];
    cur = cur[parts[i] as string];
  }
  return parts;
}

function lookup(source: Rec, key: string): unknown {
  let cur: unknown = source;
  for (const part of pathOf(source, key)) {
    if (!isRec(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** The nested patch of one dotted key, shaped like the loaded config. */
export function patchFor(key: string, value: unknown): Rec {
  return pathOf(config.get(), key).reduceRight<unknown>((out, part) => ({ [part]: out }), value) as Rec;
}

function merge(base: Rec, patch: Rec): Rec {
  const out: Rec = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const prev = out[k];
    out[k] = isRec(v) && isRec(prev) ? merge(prev, v) : v;
  }
  return out;
}

/** The stored value of a dotted key, else its schema default. */
export function setting<T>(key: string): T {
  const stored = lookup(config.get(), key);
  if (stored !== undefined) return stored as T;
  for (const g of schema.get().groups) {
    for (const f of g.fields) if (f.key === key) return f.default as T;
  }
  return undefined as T;
}

export async function reloadConfig(): Promise<void> {
  const res = await rpc<ConfigGet>("config.get", {});
  config.set(res.config);
  configError.set(res.error);
}

async function loadSchema(): Promise<void> {
  if (schemaLoaded) return;
  schemaLoaded = true;
  try {
    schema.set(await rpc<ConfigSchema>("config.schema", {}));
  } catch {
    schemaLoaded = false;
  }
}

/** Saves a nested patch. The page shows it at once; the stored value comes back unless a newer save started. */
export async function saveSetting(patch: Rec): Promise<void> {
  const seq = ++saveSeq;
  config.set(merge(config.get(), patch));
  try {
    const res = await rpc<ConfigPatch>("config.patch", { patch, page: pageId });
    if (seq === saveSeq) config.set(res.config);
  } catch (e) {
    if (seq === saveSeq) await reloadConfig().catch(() => {});
    throw e instanceof RpcError ? e : new RpcError(0, "internal", "saveFailed", String(e));
  }
}

onTopic("config", () => {
  void reloadConfig().catch(() => {});
});

connection.subscribe((state) => {
  if (state !== "open") return;
  void reloadConfig().catch(() => {});
  void loadSchema();
});
