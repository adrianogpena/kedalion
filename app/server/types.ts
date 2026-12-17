// Shared types of the app composition root. Skeleton: not edited by the groups that fill app/server.
import type { Link, ModuleContext, ModuleDef, Registry } from "@kedalion/core";
import type { Approvals, Auth, BootFlags, BootState, Confirm, ConfirmMessage, ConfigStore, Connection, HookContext, Instance, Listener, Log, Notifier, Unsubscribe } from "@kedalion/core";
import type { Db, PlatformPort, StorePort } from "@kedalion/core/ports";
import type { ShellHost } from "@kedalion/platform/shell-host";

export class NotImplemented extends Error {}

export function notImplemented(group: string): never {
  throw new NotImplemented(`not implemented: ${group}`);
}

export interface AppFlags extends BootFlags {
  /** `--port`. */
  port?: number;
  register?: boolean;
  usageFrom?: string;
  restoreWait?: number;
  openUrl?: string;
}

export interface AppOptions {
  home: string;
  flags: AppFlags;
  /** Repo root (icon, `app/web/dist`, the commit shown by `info`). */
  root: string;
  /** Test seams: fake modules, platform, store, desktop and process exit. */
  modules?: ModuleDef[];
  platform?: PlatformPort;
  store?: StorePort;
  desktop?: { openExternal(url: string): void | Promise<void>; toast(input: { title: string; body?: string; link?: string }): void };
  exit?(code: number): void;
  print?(message: string): void;
  now?(): number;
}

/** The one topic bus: pages subscribe over the control socket, modules listen with `on`. */
export interface AppBus {
  publish(name: string, data: unknown): void;
  /** Pages only (server listeners do not count). */
  subscriberCount(name: string): number;
  /** Server-side listener of one topic name. */
  on(name: string, cb: (data: unknown) => void): Unsubscribe;
  connect(send: (frame: string) => void): Connection;
}

/** Slots later parts fill; a part that is missing leaves its slot undefined and the caller treats it as "not available". */
export interface AppHost {
  /** g5: sends a `ui.confirm` message to one page's control socket. */
  deliver?(page: string, message: ConfirmMessage): void;
  /** g5: the connected pages (`popout` = the view id of a pop-out). */
  pages?(): { page: string; popout?: string }[];
  /** g5: asks the given pages a question over the control socket and resolves with the answers that came in time (missing page = no answer). */
  askPages?(topic: "ui.dirty" | "ui.flush" | "ui.save" | "ui.notice", data: unknown, timeoutMs: number, page?: string): Promise<Map<string, unknown>>;
  /** g6. */
  windows?: AppWindows;
  /** g6: applies a `kedalion://` link (undefined = bring the main window forward). */
  openLink?(link: Link | undefined): void | Promise<void>;
  /** g7: the guarded quit; resolves false when the user cancelled. */
  quit?(reason: "user" | "signal"): Promise<boolean>;
  /** Set while a restore is staged: starts the next process, called just before exit. */
  relaunch?(): void;
}

/** What `compose` returns (g4): every long-lived object of the process. */
export interface App {
  opts: AppOptions;
  home: string;
  flags: AppFlags;
  state: BootState;
  log: Log;
  config: ConfigStore;
  confirm: Confirm;
  approvals: Approvals;
  auth: Auth;
  bus: AppBus;
  notifier: Notifier;
  registry: Registry;
  platform: PlatformPort;
  store: StorePort;
  instance: Instance;
  host: AppHost;
  /** The port of the listener, 0 before it listens. */
  port(): number;
  setPort(port: number): void;
  origin(): string;
  /** Set by boot step `db`; throws before. */
  db(): Db;
  /** Builds the context of one module; the first call binds the db and the stores that need it. */
  moduleContext(ctx: HookContext, module: ModuleDef): ModuleContext;
  /** Runs `onQuit` of every module in shutdown order (lifecycle.md L40-54); a failing hook is logged and skipped. */
  quitModules(): Promise<void>;
  /** Closes the db and log, releases the lock and ends the process. */
  exit(code: number): void;
}

export interface AppServer {
  listen(): Promise<Listener>;
  /** A URL with a fresh one-time session code; `popout` adds the view id. */
  launchUrl(popout?: string): string;
}

export interface AppWindows {
  openMain(): void;
  popOut(view: string, title?: string): Promise<{ id: string }>;
  /** Closes the view's pop-out like the user closing it (drafts settled) and returns the view to the main window. */
  popIn(view: string): Promise<void>;
  list(): { id: string; view: string }[];
  /** Reopens the pop-outs whose `window_state.open` is 1. */
  restoreOpenSet(): void;
  /** Saves placements, closes every window and clears `open` (a clean quit restores no pop-outs; a crash leaves them open), resolves when all are gone. */
  closeAll(): Promise<void>;
  /** Hides every window at once (shutdown started); they are closed later by `closeAll`. */
  hideAll?(): void;
  focusMain(): void;
}

export interface WindowsDeps {
  app: App;
  server: Pick<AppServer, "launchUrl">;
  shell: ShellHost;
}

export interface QuitDeps {
  app: App;
  windows: AppWindows;
  shell: Pick<ShellHost, "onEndOfSession">;
  /** Resolves when the indexer Worker acknowledged its flush. */
  flushWorker?(): Promise<void>;
}

export interface Quit {
  /** Guard, dialog, shutdown sequence, flags, exit. A second call while the dialog is open only focuses it (resolves false). */
  quit(reason: "user" | "signal"): Promise<boolean>;
}

export interface RestoreParts {
  /** Boot hook `askCrashLoop`: asks, resolves with nothing; the answer is applied inside. */
  askCrashLoop(ctx: HookContext): Promise<void>;
  /** Boot hook `restore`: every module's `restore`, then at most one toast. */
  restore(ctx: HookContext): Promise<void>;
  /** Boot hook `collectors`: sets the baseline mode from the decision. */
  baseline(ctx: HookContext): void;
}

export interface Ticks {
  /** Starts the 60 s tick (daily maintenance, resume detection) and the 10 min stable-run timer. */
  start(): void;
  stop(): void;
}
