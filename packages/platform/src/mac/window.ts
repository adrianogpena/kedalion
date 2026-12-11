// macOS: Cocoa needs the webview on the process main thread (S2: real window on the main thread, page served by a
// Worker or child process). Compiled by tsc, not run on Windows.
import type { OpenWindowOptions, WindowHandle, WindowPlacement } from "../shell-host";

export interface MacWebview {
  title: string;
  navigate(url: string): void;
  init(js: string): void;
  run(): void;
  destroy(): void;
}

export type MacWebviewCtor = new (debug: boolean, size: { width: number; height: number; hint: number }) => MacWebview;

const DEFAULT: WindowPlacement = { x: 0, y: 0, w: 1280, h: 820, maximized: false };

/**
 * Creates the window on the calling (main) thread. `run()` blocks, so it starts on the next tick and this returns the
 * handle first. The library has no cross-thread calls: focus, show, zoom and placement are not available while it runs,
 * `setTitle` and `close` work from the main thread only.
 */
export function openMacWindow(opts: OpenWindowOptions, deps: { Webview: MacWebviewCtor; init?: string; debug?: boolean }): WindowHandle {
  const placement = opts.placement ?? DEFAULT;
  const webview = new deps.Webview(deps.debug ?? false, { width: placement.w, height: placement.h, hint: 0 });
  webview.title = opts.title;
  if (deps.init) webview.init(deps.init);
  webview.navigate(opts.url);
  const closeCbs: Array<() => void> = [];
  const crashCbs: Array<() => void> = [];
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    for (const cb of closeCbs) cb();
  };
  setTimeout(() => {
    webview.run();
    finish();
  }, 0);
  return {
    id: opts.id,
    focus() {},
    show() {},
    close() {
      if (closed) return;
      webview.destroy();
      finish();
    },
    setTitle(t) {
      webview.title = t;
    },
    setZoom() {},
    placement: () => placement,
    onClose(cb) {
      if (closed) cb();
      else closeCbs.push(cb);
    },
    onCloseRequest() {},
    onCrash(cb) {
      crashCbs.push(cb);
    },
  };
}
