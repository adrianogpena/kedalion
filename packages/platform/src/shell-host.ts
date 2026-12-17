// The shell-host interface: what the app shell needs from a native window layer. The app shell (build step 7) wires an
// implementation in: win/window.ts (a Worker per window), mac/window.ts (main-thread window).
// Not here: toasts are notifier.ts, the quit guard is core's. This interface only reports the OS signals (window closed,
// webview crashed, end of session) and the shell decides what to do.
import type { EndOfSessionHandler } from "./end-of-session";

/** Window geometry in virtual-screen pixels; `w`/`h` are the restored size when `maximized`. */
export interface WindowPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  maximized: boolean;
}

export interface OpenWindowOptions {
  /** Unique per window; a pop-out uses its view id. */
  id: string;
  url: string;
  title: string;
  /** Path to a .ico file for the title bar and taskbar (Windows). */
  icon?: string;
  /** Restored on open. Omitted: the default size, centred by the OS. */
  placement?: WindowPlacement;
  /**
   * A user close (button, Alt+F4) does not close the window: it reports `onCloseRequest` and the shell decides.
   * `handle.close()` always closes. Windows only; macOS ignores it.
   */
  guardClose?: boolean;
  /** No OS title bar; the page draws its own window buttons and drag area (`window.__kedalionWindow`). Windows only. */
  frameless?: boolean;
}

export interface WindowHandle {
  readonly id: string;
  /** Brings the window to the front. No-op until the native window exists. */
  focus(): void;
  show(): void;
  /** Hides the window at once; used while shutting down so closing looks instant. Windows only. */
  hide?(): void;
  /** Closes the window (also a `guardClose` one); onClose fires once it is gone. */
  close(): void;
  setTitle(title: string): void;
  /** Zoom factor of the page (1 = 100%). Windows only; elsewhere ignored. */
  setZoom(factor: number): void;
  /** Last known geometry: live while the window exists, the one at close afterwards. */
  placement(): WindowPlacement;
  /** Runs once the window is gone (immediately if it already is). */
  onClose(cb: () => void): void;
  /** Runs on each user close of a `guardClose` window, which stays open; the placement is updated first. */
  onCloseRequest(cb: () => void): void;
  /** Runs when the webview's process died (the window may stay on screen, blank). */
  onCrash(cb: () => void): void;
}

export interface ShellHost {
  /** False where no native window can be created (headless). */
  readonly supportsNativeWindow: boolean;
  openWindow(opts: OpenWindowOptions): WindowHandle;
  /** Registers the OS logoff/shutdown handler: `query()` resolving means the session may end, rejecting vetoes it; `end(confirmed)` follows. */
  onEndOfSession(handler: EndOfSessionHandler): void;
  /** A blocking error box (Windows) or stderr, for failures before any window exists. */
  showError(title: string, message: string): void;
}

export type { EndOfSessionHandler };
