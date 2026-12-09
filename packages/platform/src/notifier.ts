import { createToaster, fileUri, type Toaster } from "./win/toast";

export interface NotifyInput {
  title?: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  /** A raw click target (`kedalion://...`); wins over `url` and `path`. */
  launch?: string;
  /** Ignores do-not-disturb (hook toasts, the SQL confirm toast). */
  force?: boolean;
}

export interface NotificationEntry {
  id: number;
  time: number;
  view: string;
  title: string;
  body: string;
  path?: string;
  url?: string;
  scope?: string;
  muted: boolean;
}

export interface NotifierOptions {
  /** `agents.doNotDisturb`, passed in by core. */
  doNotDisturb?: () => boolean;
  /** Absolute path of the committed 96 px PNG of a view; undefined = no logo. */
  logoFor?: (view: string) => string | undefined;
  /** Window title default. */
  appName?: string;
  toaster?: Toaster;
  now?: () => number;
  max?: number;
  platform?: NodeJS.Platform;
}

export interface Notifier {
  notify(view: string, input: NotifyInput): NotificationEntry;
  /** Newest first, at most 200. */
  log(): NotificationEntry[];
  /** True once the Windows toast host gave up (3 deaths in 60 s). */
  toastsStopped(): boolean;
  close(): Promise<number | null>;
}

/** The in-memory log (ring of 200) plus the OS toast; only `agents` entries are muted by do-not-disturb. */
export function createNotifier(opts: NotifierOptions = {}): Notifier {
  const toaster = opts.toaster ?? createToaster({ platform: opts.platform });
  const appName = opts.appName ?? "Kedalion";
  const now = opts.now ?? Date.now;
  const max = opts.max ?? 200;
  const entries: NotificationEntry[] = [];
  let nextId = 1;

  return {
    notify(view, input) {
      const muted = view === "agents" && !input.force && (opts.doNotDisturb?.() ?? false);
      const entry: NotificationEntry = {
        id: nextId++,
        time: now(),
        view,
        title: input.title ?? appName,
        body: input.body,
        muted,
        ...(input.path !== undefined && { path: input.path }),
        ...(input.url !== undefined && { url: input.url }),
        ...(input.scope !== undefined && { scope: input.scope }),
      };
      entries.unshift(entry);
      if (entries.length > max) entries.length = max;
      if (!muted) {
        const launch = input.launch ?? input.url ?? (input.path ? fileUri(input.path) : "");
        toaster.show({ title: entry.title, body: entry.body, launch, icon: opts.logoFor?.(view) });
      }
      return entry;
    },
    log: () => [...entries],
    toastsStopped: () => toaster.stopped(),
    close: () => toaster.close(),
  };
}
