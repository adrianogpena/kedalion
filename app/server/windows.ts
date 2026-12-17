// g6: the main window and pop-outs over a ShellHost, `window_state`, webview crash reopen.
// Spec: app.md L293-301 (window state and pop-outs); lifecycle.md L58-60 (webview crash, pop-out close).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@kedalion/contract";
import { rewriteWindow } from "@kedalion/explorer/journal";
import type { OpenWindowOptions, WindowHandle, WindowPlacement } from "@kedalion/platform/shell-host";
import { createLinkRouter } from "./links";
import { DIRTY_ASK_MS, SAVE_ASK_MS } from "./quit";
import type { AppWindows, WindowsDeps } from "./types";

export const MAIN_TITLE = "Kedalion";
/** The window and taskbar icon; a window without it shows the icon of the bun executable, which is how `dev:window` stays apart from the installed app. */
const ICON_FILE = join(import.meta.dir, "..", "assets", "kedalion.ico");
const WINDOW_ICON = process.env.KEDALION_DEV_WINDOW !== "1" && existsSync(ICON_FILE) ? ICON_FILE : undefined;
export const PLACEMENT_SAVE_MS = 1000;
export const CRASH_REOPEN_MAX = 3;
export const CRASH_WINDOW_MS = 60_000;
export const CRASH_TEXT = "The window keeps failing and was closed.";
const FLUSH_ASK_MS = 2000;
/** Per-window wait for its close event during shutdown; a window that never reports it must not block the exit. */
export const CLOSE_ALL_MS = 1500;
const VIEW_RE = /^[\w.-]+$/;

export interface WindowTimers {
  /** Returns the cancel function. */
  setTimer(fn: () => void, ms: number): () => void;
}

const realTimers: WindowTimers = {
  setTimer(fn, ms) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

interface Row {
  id: string;
  kind: "main" | "popout";
  view: string | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  maximized: number;
  open: number;
}

interface Entry {
  id: string;
  rowId: string;
  kind: "main" | "popout";
  view: string;
  title: string;
  handle: WindowHandle;
  /** Set while the window is closed on purpose (reopen, close-all, give-up): its close is not a user close. */
  quiet: boolean;
  closed: boolean;
  lastSaved: string;
  cancelPoll: (() => void) | undefined;
  crashes: number[];
  closing: boolean;
}

const placementKey = (p: WindowPlacement) => `${p.x},${p.y},${p.w},${p.h},${p.maximized ? 1 : 0}`;

function rowPlacement(row: Row | undefined): WindowPlacement | undefined {
  if (!row || row.x === null || row.y === null || row.w === null || row.h === null) return undefined;
  return { x: row.x, y: row.y, w: row.w, h: row.h, maximized: row.maximized === 1 };
}

const label = (view: string) => (view.length === 0 ? view : view[0]!.toUpperCase() + view.slice(1));

export interface WindowsExtras {
  timers?: WindowTimers;
  /** Opens an http(s) URL in the OS browser for `kedalion://browser?...&external=1`. */
  openExternal?(url: string): void | Promise<void>;
}

export function createWindows(deps: WindowsDeps, extras: WindowsExtras = {}): AppWindows {
  const { app, server, shell } = deps;
  const timers = extras.timers ?? realTimers;
  const log = app.log("windows");
  const now = app.opts.now ?? Date.now;
  const entries = new Map<string, Entry>();
  let closingAll = false;

  const zoom = (): number => {
    const z = (app.config.get().appearance as { zoom?: unknown } | undefined)?.zoom;
    return typeof z === "number" && z > 0 ? z : 1;
  };

  const publish = () => app.bus.publish("windows", list());

  function list(): { id: string; view: string }[] {
    return [...entries.values()].filter((e) => e.kind === "popout" && !e.closed).map((e) => ({ id: e.id, view: e.view }));
  }

  const selectRow = (rowId: string): Row | undefined => app.db().get<Row>("select * from window_state where id = ?", [rowId]);

  function savePlacement(e: Entry, open?: 0 | 1): void {
    const p = e.handle.placement();
    e.lastSaved = placementKey(p);
    try {
      app.db().run(
        `insert into window_state (id, kind, view, x, y, w, h, maximized, open) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h, maximized = excluded.maximized,
           view = case when excluded.kind = 'popout' then excluded.view else window_state.view end${open === undefined ? "" : ", open = excluded.open"}`,
        [e.rowId, e.kind, e.kind === "popout" ? e.view : null, p.x, p.y, p.w, p.h, p.maximized ? 1 : 0, open ?? 0],
      );
    } catch (err) {
      log.warn(`window_state write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function poll(e: Entry): void {
    e.cancelPoll = timers.setTimer(() => {
      if (e.closed) return;
      if (placementKey(e.handle.placement()) !== e.lastSaved) savePlacement(e);
      poll(e);
    }, PLACEMENT_SAVE_MS);
  }

  function windowOptions(kind: "main" | "popout", id: string, view: string, title: string, placement: WindowPlacement | undefined): OpenWindowOptions {
    return {
      id,
      url: server.launchUrl(kind === "popout" ? view : undefined),
      title,
      guardClose: true,
      frameless: true,
      ...(WINDOW_ICON ? { icon: WINDOW_ICON } : {}),
      ...(placement ? { placement } : {}),
    };
  }

  function open(kind: "main" | "popout", view: string, title: string, rowId: string, id: string, placement: WindowPlacement | undefined, crashes: number[] = []): Entry {
    const handle = shell.openWindow(windowOptions(kind, id, view, title, placement));
    const e: Entry = { id, rowId, kind, view, title, handle, quiet: false, closed: false, lastSaved: placementKey(handle.placement()), cancelPoll: undefined, crashes, closing: false };
    entries.set(id, e);
    handle.setZoom(zoom());
    handle.onCloseRequest(() => void closeRequested(e));
    handle.onCrash(() => crashed(e));
    handle.onClose(() => gone(e));
    poll(e);
    return e;
  }

  function gone(e: Entry): void {
    if (e.closed) return;
    e.closed = true;
    e.cancelPoll?.();
    if (entries.get(e.id) === e) entries.delete(e.id);
    if (e.quiet || closingAll) return;
    // The OS closed it without a request (unguarded path): treat as the user closing it.
    finishUserClose(e);
  }

  function finishUserClose(e: Entry): void {
    if (e.kind === "popout") {
      returnToMain(e);
    } else {
      app.host.quit?.("user");
    }
  }

  function returnToMain(e: Entry): void {
    savePlacement(e, 0);
    if (e.view === "explorer") moveJournal("main");
    publish();
  }

  function moveJournal(windowId: string): void {
    try {
      rewriteWindow(windowId);
    } catch (err) {
      log.warn(`explorer journal rewrite failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function closeQuietly(e: Entry): void {
    e.quiet = true;
    e.cancelPoll?.();
    e.handle.close();
    e.closed = true;
    if (entries.get(e.id) === e) entries.delete(e.id);
  }

  /** Saves or discards the pop-out's drafts and flushes its journal; false keeps the window open. */
  async function settleDrafts(e: Entry): Promise<boolean> {
    const page = app.host.pages?.().find((p) => p.popout === e.view)?.page;
    if (page === undefined || !app.host.askPages) return true;
    const ask = async (topic: "ui.dirty" | "ui.flush" | "ui.save", data: unknown, ms: number) => {
      const answers = await app.host.askPages!(topic, data, ms, page);
      return { answered: answers.has(page), value: answers.get(page) };
    };

    const state = await ask("ui.dirty", {}, DIRTY_ASK_MS);
    const v = state.value as { unsaved?: unknown; untitled?: unknown } | undefined;
    const n = (typeof v?.unsaved === "number" ? v.unsaved : 0) + (typeof v?.untitled === "number" ? v.untitled : 0);
    const dirty = !state.answered || n > 0;
    if (dirty) {
      const r = await app.confirm.ask(
        { title: "Unsaved changes", message: `${e.title} has unsaved tabs.`, ok: "Save", alt: { label: "Don't Save", danger: true } },
        { page },
      );
      if (!r.ok) return false;
      if (r.choice === "alt") {
        await ask("ui.flush", { discard: true }, FLUSH_ASK_MS);
      } else {
        const saved = await ask("ui.save", {}, SAVE_ASK_MS);
        if ((saved.value as { ok?: unknown } | undefined)?.ok !== true) return false;
      }
    }
    if (dirty || e.view === "explorer") await ask("ui.flush", {}, FLUSH_ASK_MS);
    return true;
  }

  async function closeRequested(e: Entry): Promise<void> {
    if (e.closed || e.closing) return;
    if (e.kind === "main") {
      if (app.host.quit && shell.supportsNativeWindow) void app.host.quit("user");
      else closeQuietly(e);
      return;
    }
    e.closing = true;
    try {
      if (!(await settleDrafts(e)) || e.closed) return;
      closeQuietly(e);
      returnToMain(e);
    } finally {
      e.closing = false;
    }
  }

  function crashed(e: Entry): void {
    if (e.closed || closingAll) return;
    const t = now();
    const recent = e.crashes.filter((c) => t - c < CRASH_WINDOW_MS);
    log.warn(`webview of window ${e.id} crashed`);
    if (recent.length >= CRASH_REOPEN_MAX) {
      closeQuietly(e);
      if (e.kind === "popout") {
        app.notifier.notify("app", { body: CRASH_TEXT, force: true });
        returnToMain(e);
      } else {
        log.error(CRASH_TEXT);
        shell.showError(MAIN_TITLE, CRASH_TEXT);
        app.exit(1);
      }
      return;
    }
    recent.push(t);
    savePlacement(e);
    const placement = e.handle.placement();
    closeQuietly(e);
    open(e.kind, e.view, e.title, e.rowId, e.id, placement, recent);
  }

  function popOutEntry(view: string): Entry | undefined {
    const e = entries.get(view);
    return e && e.kind === "popout" && !e.closed ? e : undefined;
  }

  function openPopOut(view: string, title?: string): Entry {
    const existing = popOutEntry(view);
    if (existing) {
      existing.handle.focus();
      return existing;
    }
    const row = selectRow(`popout-${view}`);
    const e = open("popout", view, title ?? label(view), `popout-${view}`, view, rowPlacement(row));
    savePlacement(e, 1);
    publish();
    return e;
  }

  const self: AppWindows = {
    openMain() {
      const existing = entries.get("main");
      if (existing && !existing.closed) {
        existing.handle.focus();
        return;
      }
      open("main", "", MAIN_TITLE, "main", "main", rowPlacement(selectRow("main")));
    },
    async popOut(view, title) {
      if (!shell.supportsNativeWindow) throw new AppError("internal", "popoutUnsupported", "Pop-outs are not available.");
      if (typeof view !== "string" || !VIEW_RE.test(view) || (title !== undefined && (typeof title !== "string" || title.length > 200))) {
        throw new AppError("invalid", "popoutInvalid", "Invalid pop-out view or title");
      }
      if (view === "explorer" && !popOutEntry(view)) {
        // The Explorer moves windows: its drafts reach the journal before the rows change window.
        await app.host.askPages?.("ui.flush", {}, FLUSH_ASK_MS);
        moveJournal(view);
      }
      return { id: openPopOut(view, title).id };
    },
    async popIn(view) {
      const e = popOutEntry(view);
      if (!e) return;
      await closeRequested(e);
      if (e.closed) entries.get("main")?.handle.focus();
    },
    list,
    restoreOpenSet() {
      if (!shell.supportsNativeWindow) return;
      const rows = app.db().all<Row>("select * from window_state where kind = 'popout' and open = 1");
      for (const row of rows) {
        if (row.view === null || !VIEW_RE.test(row.view)) continue;
        try {
          openPopOut(row.view);
        } catch (err) {
          log.warn(`pop-out ${row.view} not restored: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    async closeAll() {
      closingAll = true;
      const all = [...entries.values()].filter((e) => !e.closed);
      await Promise.all(
        all.map(async (e) => {
          savePlacement(e, 0);
          e.quiet = true;
          e.cancelPoll?.();
          e.handle.hide?.();
          const t0 = now();
          const reported = await new Promise<boolean>((resolve) => {
            const cancel = timers.setTimer(() => resolve(false), CLOSE_ALL_MS);
            e.handle.onClose(() => {
              cancel();
              resolve(true);
            });
            e.handle.close();
          });
          if (!reported || now() - t0 >= 200) log.info(`window ${e.id} ${reported ? "closed" : "did not report its close"} after ${now() - t0} ms`);
          e.closed = true;
          entries.delete(e.id);
        }),
      );
    },
    hideAll() {
      for (const e of entries.values()) if (!e.closed) e.handle.hide?.();
    },
    focusMain() {
      const main = entries.get("main");
      if (main && !main.closed) main.handle.focus();
      else if (!closingAll) self.openMain();
    },
  };

  app.bus.on("config", (keys) => {
    if (Array.isArray(keys) && keys.includes("appearance")) for (const e of entries.values()) if (!e.closed) e.handle.setZoom(zoom());
  });

  const router = createLinkRouter({
    windows: self,
    publish: app.bus.publish,
    log,
    ...(extras.openExternal ? { openExternal: extras.openExternal } : {}),
  });
  app.host.windows = self;
  app.host.openLink = (link) => router(link);
  return self;
}
