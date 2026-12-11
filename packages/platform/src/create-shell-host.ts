// The real ShellHost: a Worker window on Windows, a main-thread window on macOS, nothing elsewhere.
import { startEndOfSession as realStartEndOfSession, type EndOfSessionDispatcher, type EndOfSessionHandler, type StartedEndOfSession } from "./end-of-session";
import type { OpenWindowOptions, ShellHost, WindowHandle } from "./shell-host";
import { showError as realShowError } from "./show-error";

export interface ShellHostDeps {
  platform?: NodeJS.Platform;
  /** Windows: opens one window; `endOfSession` is set when the end-of-session signal goes through windows. */
  openNativeWindow?: (opts: OpenWindowOptions, deps: { endOfSession?: EndOfSessionDispatcher }) => WindowHandle;
  openMacWindow?: (opts: OpenWindowOptions) => WindowHandle;
  startEndOfSession?: (handler: EndOfSessionHandler) => StartedEndOfSession;
  showError?: (title: string, message: string) => void;
}

function realNative(opts: OpenWindowOptions, deps: { endOfSession?: EndOfSessionDispatcher }): WindowHandle {
  const mod = require("./win/window") as typeof import("./win/window");
  return mod.openNativeWindow(opts, deps);
}

function realMac(opts: OpenWindowOptions): WindowHandle {
  // Variable specifier: webview-bun ships .ts sources that do not typecheck under this repo's settings.
  const specifier = "webview-bun";
  const { Webview } = require(specifier) as { Webview: import("./mac/window").MacWebviewCtor };
  const mod = require("./mac/window") as typeof import("./mac/window");
  return mod.openMacWindow(opts, { Webview });
}

/**
 * `onEndOfSession` must be called before the first `openWindow`: windows opened earlier do not forward the OS signal.
 * Where neither window layer exists `supportsNativeWindow` is false and `openWindow` throws.
 */
export function createShellHost(deps: ShellHostDeps = {}): ShellHost {
  const platform = deps.platform ?? process.platform;
  const openNative = deps.openNativeWindow ?? (platform === "win32" ? realNative : undefined);
  const openMac = deps.openMacWindow ?? (platform === "darwin" ? realMac : undefined);
  const start = deps.startEndOfSession ?? ((h: EndOfSessionHandler) => realStartEndOfSession(h, { platform }));
  let session: StartedEndOfSession | undefined;
  return {
    supportsNativeWindow: openNative !== undefined || openMac !== undefined,
    openWindow(opts) {
      if (openNative) return openNative(opts, { endOfSession: session?.viaWindows ? session.dispatcher : undefined });
      if (openMac) return openMac(opts);
      throw new Error("This platform has no native window.");
    },
    onEndOfSession(handler) {
      session?.stop();
      session = start(handler);
    },
    showError: deps.showError ?? realShowError,
  };
}
