import { AppError } from "@kedalion/contract";
import { randomHex } from "./auth";
import type { Approvals } from "./approvals";
import type { Log } from "./log";
import type { ModuleStores } from "./module-stores";
import { parseLink } from "./link";
import type { DesktopPort, ToastInput } from "./ports";
import type { Dialog, ProjectsStore, UiStateStore } from "./stores";
import { TOAST_LOG_LIMIT } from "./topics";

export interface NotificationEntry {
  id: string;
  time: number;
  view: string;
  title: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  muted: boolean;
}

export interface Notifier {
  notify(view: string, toast: ToastInput): NotificationEntry;
  /** Newest first, at most 200; not persisted. */
  log(): NotificationEntry[];
}

export interface NotifierOptions {
  desktop: Pick<DesktopPort, "notify">;
  /** `agents.doNotDisturb`. */
  doNotDisturb(): boolean;
  /** Publishes a `toast` topic message. */
  publish?(topic: string, data: unknown): void;
  now?: () => number;
  randomId?: () => string;
}

/** One notifier: log first (ring of 200), then the OS toast unless muted. Only `agents` entries can be muted, and `force` ignores it. */
export function createNotifier(opts: NotifierOptions): Notifier {
  const entries: NotificationEntry[] = [];
  const now = opts.now ?? Date.now;
  const randomId = opts.randomId ?? (() => randomHex(8));
  return {
    notify(view, toast) {
      const muted = view === "agents" && toast.force !== true && opts.doNotDisturb();
      const entry: NotificationEntry = {
        id: randomId(),
        time: now(),
        view,
        title: toast.title ?? "Kedalion",
        body: toast.body,
        muted,
      };
      if (toast.path !== undefined) entry.path = toast.path;
      if (toast.url !== undefined) entry.url = toast.url;
      if (toast.scope !== undefined) entry.scope = toast.scope;
      entries.unshift(entry);
      if (entries.length > TOAST_LOG_LIMIT) entries.length = TOAST_LOG_LIMIT;
      opts.publish?.("toast", entry);
      if (!muted) opts.desktop.notify(view, { ...toast, title: entry.title });
      return entry;
    },
    log: () => entries.slice(),
  };
}

export type Caller = { kind: "page" | "mcp" | "system"; id?: string };

export type Unsubscribe = () => void;
export type SubscribeFn = (topic: string, listener: (data: unknown) => void) => Unsubscribe;

export interface CoreContext {
  origin(): string;
  link: {
    parse: typeof parseLink;
    /** http(s) only; any other URL is `badRequest`. */
    openExternal(url: string): Promise<void>;
  };
  notifications: Notifier;
  stores: { projects: ProjectsStore; uiState: UiStateStore; dialog: Dialog } & Partial<ModuleStores>;
  log: Log;
  caller: Caller;
  files: { registerRoot(path: string, id?: string): void };
  subscribe: SubscribeFn;
  approvals: Approvals;
}

export interface ContextSlots {
  registerRoot?: (path: string, id?: string) => void;
  subscribe?: SubscribeFn;
  /** Stores of modules, merged into `ctx.stores`. */
  stores?: Partial<ModuleStores>;
}

export interface ContextDeps {
  origin(): string;
  desktop: Pick<DesktopPort, "openExternal">;
  notifications: Notifier;
  stores: { projects: ProjectsStore; uiState: UiStateStore; dialog: Dialog };
  log: Log;
  approvals: Approvals;
  caller?: Caller;
}

export const notReady = (what: string) => new AppError("internal", "notReady", `${what} is not ready`);

export function validExternalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export interface ContextHandle {
  ctx: CoreContext;
  /** `files.registerRoot` and `subscribe` are filled by the modules of step 6; calls throw `notReady` until then. */
  fill(slots: ContextSlots): void;
}

export function createContext(deps: ContextDeps): ContextHandle {
  const slots: ContextSlots = {};
  const ctx: CoreContext = {
    origin: deps.origin,
    link: {
      parse: parseLink,
      async openExternal(url) {
        if (!validExternalUrl(url)) throw new AppError("invalid", "badRequest", "Invalid request.");
        await deps.desktop.openExternal(url);
      },
    },
    notifications: deps.notifications,
    stores: { ...deps.stores },
    log: deps.log,
    caller: deps.caller ?? { kind: "system" },
    files: {
      registerRoot(path, id) {
        if (!slots.registerRoot) throw notReady("files.registerRoot");
        slots.registerRoot(path, id);
      },
    },
    subscribe(topic, listener) {
      if (!slots.subscribe) throw notReady("subscribe");
      return slots.subscribe(topic, listener);
    },
    approvals: deps.approvals,
  };
  return {
    ctx,
    fill({ stores, ...rest }) {
      Object.assign(slots, rest);
      if (stores) Object.assign(ctx.stores, stores);
    },
  };
}

/** The same context for another caller. */
export const withCaller = (ctx: CoreContext, caller: Caller): CoreContext => ({ ...ctx, caller });
