import { defineModule, type ModuleContext, type RouteImpl } from "@kedalion/core";
import { defaultEditorDeps, editorDeps, editorRoutes } from "./editors-routes";
import { createFilesRoots, createFilesService, filesHolder, type FilesRoots } from "./files-service";
import { fsHolder } from "./holder";
import { rootsChanged, setWatchSource } from "./page-watch";
import { rawResponse } from "./raw";
import { archiveRoutes } from "./routes-archive";
import { readRoutes } from "./routes-read";
import { uploadHandler, writeRoutes } from "./routes-write";
import { downloadHandler, ticketRoutes, viewHandler } from "./tickets-routes";
import { filesChanges, type Batch } from "./topics";
import { DEFAULT_EXCLUDE, type Watchers } from "./watcher";
import { defaultWriteDeps, writeHolder } from "./write";

/** Re-reads the project list into the root table; one read serves every caller waiting at the time. */
let refreshRoots: () => Promise<void> = async () => {};
let current: { stop(): void } | undefined;

const wrap = (r: RouteImpl, after?: (input: unknown, out: unknown) => void): RouteImpl => ({
  def: r.def,
  handler: async (input, rc) => {
    await refreshRoots();
    const out = await r.handler(input, rc);
    after?.(input, out);
    return out;
  },
});

/** `files.list` also tells the watcher which folder a client holds, so the reconcile can heal it. */
let noteListed: Watchers["noteListed"] = () => {};
const listed = (input: unknown, out: unknown) => {
  const i = input as { root: string; path: string };
  const entries = (out as { entries?: Parameters<Watchers["noteListed"]>[2] }).entries;
  if (entries) noteListed(i.root, i.path, entries);
};

const routes: RouteImpl[] = [...readRoutes, ...writeRoutes, ...archiveRoutes, ...editorRoutes, ...ticketRoutes].map((r) =>
  wrap(r, r.def.id === "files.list" ? listed : undefined),
);

/** The configured `explorer.exclude`: the group object `{explorer: {exclude}}` or a flat key. */
export function excludeOf(config: Record<string, unknown>): string[] {
  const group = config.explorer as { exclude?: unknown } | undefined;
  const value = group?.exclude ?? config["explorer.exclude"];
  return Array.isArray(value) && value.every((g) => typeof g === "string") ? (value as string[]) : DEFAULT_EXCLUDE;
}

async function start(mctx: ModuleContext): Promise<void> {
  const { ctx } = mctx;
  const roots: FilesRoots = createFilesRoots();
  let inflight: Promise<void> | undefined;
  const readRoots = () => ctx.stores.projects.list().then((list) => roots.setProjects(list.map((p) => ({ id: p.id, path: p.path }))));
  refreshRoots = () =>
    (inflight ??= readRoots().finally(() => {
      inflight = undefined;
    }));
  await refreshRoots();
  const { service, watchers } = createFilesService({
    roots,
    publish: (batch: Batch) => mctx.topics.publish("files.changes", batch),
    exclude: () => excludeOf(mctx.config.get()),
    refresh: refreshRoots,
    warn: (message) => mctx.log.warn(message),
  });
  noteListed = watchers.noteListed;
  fsHolder.set(service.fs);
  filesHolder.set(service);
  writeHolder.set(defaultWriteDeps(service.fs, ctx.stores.dialog));
  editorDeps.set(defaultEditorDeps(mctx.db, ctx.stores.dialog));
  mctx.fill({
    registerRoot: (path, id) => {
      roots.register(path, id);
      rootsChanged();
    },
  });
  watchers.startTimer();
  current = service;
  setWatchSource({
    // Not `refreshRoots`: a read already in flight may predate the change that asked for this one.
    roots: async () => {
      await readRoots();
      return roots.list().map((r) => ({ id: r.id, path: r.path }));
    },
    acquire: service.watch.acquire,
  });
}

export const filesModule = defineModule({
  id: "files",
  routes,
  topics: [filesChanges],
  start,
  onQuit: () => {
    current?.stop();
    current = undefined;
  },
});

const fresh =
  <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    await refreshRoots();
    return fn(...args);
  };

/** The byte-level handlers the shell wires (P3): the route kind of core RPC has no binary body or response. */
export const binaryHandlers = {
  rawResponse: fresh(rawResponse),
  uploadHandler: fresh(uploadHandler),
  downloadHandler,
  viewHandler: fresh(viewHandler),
};
