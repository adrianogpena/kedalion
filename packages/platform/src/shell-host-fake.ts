// An in-memory ShellHost for tests of the app shell. No Bun import, no native code.
import type { EndOfSessionHandler, OpenWindowOptions, ShellHost, WindowHandle, WindowPlacement } from "./shell-host";

export interface FakeWindow {
  readonly opts: OpenWindowOptions;
  readonly handle: WindowHandle;
  readonly closed: boolean;
  /** Titles set through the handle, in order. */
  readonly titles: string[];
  /** A user close: a `guardClose` window reports a close request and stays; any other closes. */
  requestClose(): void;
  /** The webview's process died. */
  crash(): void;
  /** Replaces what `handle.placement()` returns. */
  setPlacement(p: WindowPlacement): void;
}

export interface FakeShellHost extends ShellHost {
  readonly windows: FakeWindow[];
  readonly errors: Array<{ title: string; message: string }>;
  readonly endSession: {
    /** Runs the registered handler's query: resolves = allowed, rejects = vetoed. Resolves when none is registered. */
    query(): Promise<void>;
    end(confirmed: boolean): Promise<void>;
  };
}

const DEFAULT_PLACEMENT: WindowPlacement = { x: 0, y: 0, w: 1280, h: 820, maximized: false };

export function createFakeShellHost(options: { supportsNativeWindow?: boolean } = {}): FakeShellHost {
  const windows: FakeWindow[] = [];
  const errors: Array<{ title: string; message: string }> = [];
  let handler: EndOfSessionHandler | undefined;
  return {
    supportsNativeWindow: options.supportsNativeWindow ?? true,
    windows,
    errors,
    openWindow(opts) {
      const closeCbs: Array<() => void> = [];
      const requestCbs: Array<() => void> = [];
      const crashCbs: Array<() => void> = [];
      const titles: string[] = [];
      let closed = false;
      let placement = opts.placement ?? DEFAULT_PLACEMENT;
      const finish = () => {
        if (closed) return;
        closed = true;
        for (const cb of closeCbs) cb();
      };
      const handle: WindowHandle = {
        id: opts.id,
        focus() {},
        show() {},
        close: finish,
        setTitle: (t) => void titles.push(t),
        setZoom() {},
        placement: () => placement,
        onClose(cb) {
          if (closed) cb();
          else closeCbs.push(cb);
        },
        onCloseRequest: (cb) => void requestCbs.push(cb),
        onCrash: (cb) => void crashCbs.push(cb),
      };
      windows.push({
        opts,
        handle,
        get closed() {
          return closed;
        },
        titles,
        requestClose() {
          if (closed) return;
          if (opts.guardClose) for (const cb of requestCbs) cb();
          else finish();
        },
        crash() {
          if (!closed) for (const cb of crashCbs) cb();
        },
        setPlacement(p) {
          placement = p;
        },
      });
      return handle;
    },
    onEndOfSession(h) {
      handler = h;
    },
    showError(title, message) {
      errors.push({ title, message });
    },
    endSession: {
      query: () => handler?.query() ?? Promise.resolve(),
      end: async (confirmed) => void (await handler?.end(confirmed)),
    },
  };
}
