import { AppError, route, type GroupShape } from "@kedalion/contract";
import { buildSettingsSchema } from "./config-schema";
import { z } from "../../contract/node_modules/zod";
import type { ConfigStore } from "./config-store";
import type { Approvals } from "./approvals";
import type { Confirm } from "./confirm";
import { validExternalUrl, type CoreContext } from "./context";
import type { RouteImpl } from "./http";
import { createProjectsRoutes, projectsRouteDefs } from "./projects-routes";
import { defineModule, type ModuleDef } from "./registry";
import { badRequest } from "./stores";

const record = z.record(z.string(), z.unknown());
const configOut = z.strictObject({ config: record, error: z.string().optional() });

export const infoRoute = route({
  id: "info",
  input: z.strictObject({}),
  output: z.looseObject({
    name: z.string(),
    version: z.string(),
    commit: z.string(),
    platform: z.string(),
    arch: z.string(),
    hostname: z.string(),
    bun: z.string(),
    dataDir: z.string(),
    startedAt: z.number(),
  }),
});
export const configGetRoute = route({ id: "config.get", input: z.strictObject({}), output: configOut });
export const configPatchRoute = route({
  id: "config.patch",
  input: z.strictObject({ patch: record, page: z.string().optional() }),
  output: z.strictObject({ config: record }),
});
export const configOpenFileRoute = route({ id: "config.openFile", input: z.strictObject({}), output: z.strictObject({ ok: z.literal(true) }) });
export const appOpenFolderRoute = route({ id: "app.openFolder", input: z.strictObject({ what: z.enum(["logs", "data"]) }), output: z.strictObject({ ok: z.literal(true) }) });
export const configReloadRoute = route({
  id: "config.reload",
  input: z.strictObject({}),
  output: z.strictObject({ changed: z.boolean(), config: record, error: z.string().optional() }),
});
export const configApprovalsRoute = route({
  id: "config.approvals.get",
  input: z.strictObject({}),
  output: z.strictObject({ unapproved: z.array(z.strictObject({ key: z.string(), entry: z.string().optional() })) }),
});
export const configSchemaRoute = route({
  id: "config.schema",
  input: z.strictObject({}),
  output: z.strictObject({
    groups: z.array(
      z.strictObject({
        name: z.string(),
        fields: z.array(
          z.strictObject({
            key: z.string(),
            label: z.string(),
            default: z.unknown(),
            needsRestart: z.boolean(),
            schema: record,
          }),
        ),
      }),
    ),
  }),
});
export const socketTicketRoute = route({
  id: "socket.ticket",
  input: z.strictObject({}),
  output: z.strictObject({ ticket: z.string() }),
});
export const appQuitRoute = route({ id: "app.quit", input: z.strictObject({}), output: z.strictObject({ quitting: z.boolean() }) });
export const windowPopOutRoute = route({
  id: "window.popOut",
  input: z.strictObject({ view: z.string().min(1).max(60), title: z.string().max(200).optional(), path: z.string().max(4096).optional() }),
  output: z.strictObject({ supported: z.boolean(), id: z.string().optional() }),
});
export const windowPopInRoute = route({
  id: "window.popIn",
  input: z.strictObject({ view: z.string().min(1).max(60) }),
  output: z.strictObject({ supported: z.boolean() }),
});
export const windowListRoute = route({
  id: "window.list",
  input: z.strictObject({}),
  output: z.strictObject({ supported: z.boolean(), windows: z.array(z.looseObject({ id: z.string(), view: z.string() })) }),
});
export const uiAnswerRoute = route({
  id: "ui.answer",
  input: z.strictObject({
    page: z.string(),
    id: z.string(),
    ok: z.boolean(),
    value: z.string().optional(),
    choice: z.literal("alt").optional(),
  }),
  output: z.strictObject({ accepted: z.boolean() }),
});
export const uiFocusRoute = route({
  id: "ui.focus",
  input: z.strictObject({ page: z.string(), focused: z.boolean() }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const uiStateGetRoute = route({
  id: "ui.state.get",
  input: z.strictObject({ key: z.string() }),
  output: z.strictObject({ value: record.nullable() }),
});
export const uiStatePutRoute = route({
  id: "ui.state.put",
  input: z.strictObject({ key: z.string(), value: z.unknown() }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const dialogPlacesRoute = route({
  id: "dialog.places",
  input: z.strictObject({ purpose: z.string().max(80).optional(), start: z.string().optional() }),
  output: z.looseObject({ start: z.string() }),
});
export const dialogListRoute = route({ id: "dialog.list", input: z.strictObject({ path: z.string() }), output: z.looseObject({ path: z.string() }) });
export const dialogStatRoute = route({
  id: "dialog.stat",
  input: z.strictObject({ path: z.string() }),
  output: z.strictObject({ exists: z.boolean(), kind: z.enum(["dir", "file"]).optional() }),
});
export const dialogMkdirRoute = route({
  id: "dialog.mkdir",
  input: z.strictObject({ parent: z.string(), name: z.string() }),
  output: z.strictObject({ path: z.string() }),
});
export const dialogCommitRoute = route({
  id: "dialog.commit",
  input: z.strictObject({ mode: z.enum(["open", "save", "folder"]), path: z.string(), purpose: z.string().optional() }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const dialogPinRoute = route({
  id: "dialog.pin",
  input: z.strictObject({ path: z.string(), pinned: z.boolean() }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const linkOpenExternalRoute = route({
  id: "link.openExternal",
  input: z.strictObject({ url: z.string() }),
  output: z.strictObject({ ok: z.literal(true) }),
});

/** Every route the core module registers, for `bun scripts/gen-client.ts` and tests. */
export const coreRouteDefs = [
  infoRoute,
  configGetRoute,
  configPatchRoute,
  configOpenFileRoute,
  appOpenFolderRoute,
configReloadRoute,
  configApprovalsRoute,
  configSchemaRoute,
  socketTicketRoute,
  appQuitRoute,
  windowPopOutRoute,
  windowPopInRoute,
  windowListRoute,
  uiAnswerRoute,
  uiFocusRoute,
  uiStateGetRoute,
  uiStatePutRoute,
  dialogPlacesRoute,
  dialogListRoute,
  dialogStatRoute,
  dialogMkdirRoute,
  dialogCommitRoute,
  dialogPinRoute,
  linkOpenExternalRoute,
  ...projectsRouteDefs,
] as const;

export type QuitGuard = () => string | undefined | Promise<string | undefined>;

/** The quit guard items of the modules (`quitGuard`). Tool guards are not collected: the MCP registry blocks quit by the calls in flight. */
export function collectQuitGuards(modules: Pick<ModuleDef, "quitGuard">[], _ctx?: unknown): QuitGuard[] {
  const out: QuitGuard[] = [];
  for (const m of modules) if (m.quitGuard) out.push(m.quitGuard);
  return out;
}

/** Messages of the guards that block the quit, in order. */
export async function quitBlockers(guards: QuitGuard[]): Promise<string[]> {
  const out: string[] = [];
  for (const g of guards) {
    const m = await g();
    if (m) out.push(m);
  }
  return out;
}

export interface CoreModuleDeps {
  ctx: CoreContext;
  config: ConfigStore;
  confirm: Confirm;
  approvals: Approvals;
  info(): Record<string, unknown>;
  openConfigFile(): void | Promise<void>;
  /** Opens the log or data folder in the OS file manager. */
  openFolder?(what: "logs" | "data"): void | Promise<void>;
  quitGuards(): QuitGuard[];
  /** Ends the process; called 200 ms after a confirmed quit. */
  exit(): void;
  /** The app's guarded quit (guard, dialog, shutdown sequence); resolves false when cancelled. Absent: the guard and delayed `exit` below. */
  quit?(): Promise<boolean>;
  quitDelayMs?: number;
  /** Issues the one-time socket tickets (`auth.issueTicket`); absent outside the app. */
  tickets?: { issue(): string };
  /** Settings groups of the registered modules (the app groups are always included). */
  settings?(): GroupShape;
  setTimer?(fn: () => void, ms: number): void;
  /** The topic bus, for the `projects` topic. */
  publish?(name: string, data: unknown): void;
  /** Absent without a shell-host (`supported: false`). */
  windows?: {
    popOut(view: string, title?: string): Promise<{ id: string }>;
    popIn(view: string): Promise<void>;
    list(): { id: string; view: string }[];
  };
}

const lazy = <T extends object>(get: () => T): T =>
  new Proxy({} as T, { get: (_t, k) => Reflect.get(get(), k) });

/** The core routes over deps that may arrive late (static module: filled in `start`). */
export function createCoreRoutes(getDeps: () => CoreModuleDeps): RouteImpl[] {
  const deps = lazy(getDeps);
  const ctx = lazy(() => getDeps().ctx);
  const config = lazy(() => getDeps().config);
  const setTimer: NonNullable<CoreModuleDeps["setTimer"]> = (fn, ms) => (getDeps().setTimer ?? ((f, t) => void setTimeout(f, t)))(fn, ms);
  const view = () => ({ config: config.get() as Record<string, unknown>, ...(config.readError() ? { error: config.readError() } : {}) });
  const ok = () => ({ ok: true as const });

  const routes: RouteImpl[] = [
    { def: infoRoute, handler: () => deps.info() },
    {
      def: configGetRoute,
      handler: () => {
        const r = config.reload();
        if (r.changed) getDeps().publish?.("config", ["*"]);
        return view();
      },
    },
    {
      def: configPatchRoute,
      handler: async (i: { patch: Record<string, unknown>; page?: string }) => {
        const next = await config.patch(i.patch, i.page === undefined ? {} : { page: i.page });
        return { config: next };
      },
    },
    {
      def: configOpenFileRoute,
      handler: async () => {
        await deps.openConfigFile();
        return ok();
      },
    },
    {
      def: appOpenFolderRoute,
      handler: async (i: { what: "logs" | "data" }) => {
        if (!deps.openFolder) throw new AppError("internal", "notReady", "Folders cannot be opened here.");
        await deps.openFolder(i.what);
        return ok();
      },
    },
    {
      def: configReloadRoute,
      handler: () => {
        const r = config.reload();
        return { changed: r.changed, config: config.get(), ...(r.error ? { error: r.error } : {}) };
      },
    },
    { def: configApprovalsRoute, handler: () => ({ unapproved: deps.approvals.unapproved(config.get()) }) },
    { def: configSchemaRoute, handler: () => buildSettingsSchema(deps.settings?.() ?? {}) },
    {
      def: socketTicketRoute,
      handler: () => {
        const issuer = getDeps().tickets;
        if (!issuer) throw new AppError("internal", "notReady", "Socket tickets are not available.");
        return { ticket: issuer.issue() };
      },
    },
    {
      def: appQuitRoute,
      handler: async () => {
        if (deps.quit) return { quitting: await deps.quit() };
        const blockers = await quitBlockers(deps.quitGuards());
        if (blockers.length > 0) {
          const r = await deps.confirm.ask(
            { title: "Quit Kedalion?", message: blockers.join("\n"), ok: "Quit", danger: true },
            { quit: true },
          );
          if (!r.ok) return { quitting: false };
        }
        deps.confirm.withdrawAll();
        setTimer(deps.exit, deps.quitDelayMs ?? 200);
        return { quitting: true };
      },
    },
    {
      def: windowPopOutRoute,
      handler: async (i: { view: string; title?: string; path?: string }) => {
        if (!deps.windows) return { supported: false };
        const { id } = await deps.windows.popOut(i.view, i.title);
        if (i.path !== undefined && i.view === "explorer") {
          deps.publish?.("navigate", { window: i.view, verb: "explorer", value: i.path });
        }
        return { supported: true, id };
      },
    },
    {
      def: windowPopInRoute,
      handler: async (i: { view: string }) => {
        if (!deps.windows) return { supported: false };
        await deps.windows.popIn(i.view);
        return { supported: true };
      },
    },
    {
      def: windowListRoute,
      handler: () => (deps.windows ? { supported: true, windows: deps.windows.list() } : { supported: false, windows: [] }),
    },
    {
      def: uiAnswerRoute,
      handler: (i: { page: string; id: string; ok: boolean; value?: string; choice?: "alt" }) => ({
        accepted: deps.confirm.answer(i.page, {
          id: i.id,
          ok: i.ok,
          ...(i.value === undefined ? {} : { value: i.value }),
          ...(i.choice === undefined ? {} : { choice: i.choice }),
        }),
      }),
    },
    {
      def: uiFocusRoute,
      handler: (i: { page: string; focused: boolean }) => {
        deps.confirm.setFocus(i.page, i.focused);
        return ok();
      },
    },
    { def: uiStateGetRoute, handler: (i: { key: string }) => ctx.stores.uiState.get(i.key) },
    {
      def: uiStatePutRoute,
      handler: (i: { key: string; value: unknown }) => {
        ctx.stores.uiState.put(i.key, i.value);
        return ok();
      },
    },
    { def: dialogPlacesRoute, handler: (i: { purpose?: string; start?: string }) => ctx.stores.dialog.places(i.purpose, i.start) },
    { def: dialogListRoute, handler: (i: { path: string }) => ctx.stores.dialog.list(i.path) },
    { def: dialogStatRoute, handler: (i: { path: string }) => ctx.stores.dialog.stat(i.path) },
    { def: dialogMkdirRoute, handler: (i: { parent: string; name: string }) => ctx.stores.dialog.mkdir(i.parent, i.name) },
    {
      def: dialogCommitRoute,
      handler: (i: { mode: "open" | "save" | "folder"; path: string; purpose?: string }) => {
        ctx.stores.dialog.commit(i.mode, i.path, i.purpose);
        return ok();
      },
    },
    {
      def: dialogPinRoute,
      handler: (i: { path: string; pinned: boolean }) => {
        ctx.stores.dialog.pin(i.path, i.pinned);
        return ok();
      },
    },
    {
      def: linkOpenExternalRoute,
      handler: async (i: { url: string }) => {
        if (!validExternalUrl(i.url)) throw badRequest();
        await ctx.link.openExternal(i.url);
        return ok();
      },
    },
    ...createProjectsRoutes(
      () => getDeps().ctx.stores.projects,
      (name, data) => getDeps().publish?.(name, data),
    ),
  ];
  return routes;
}

export function createCoreModule(deps: CoreModuleDeps): ModuleDef {
  return defineModule({ id: "core", routes: createCoreRoutes(() => deps) });
}
