// g6: the main window and pop-outs over a ShellHost, `window_state`, webview crash reopen, links.
// Spec: app.md L293-301 (window state and pop-outs), L280-291 (link routing), L268-278 (toasts); lifecycle.md L58-60 (webview crash, pop-out close).
// OLD: kedalion/packages/shell/src/index.ts L255-310, kedalion/packages/shell/src/popouts.ts.
import { notImplemented, type AppWindows, type WindowsDeps } from "./types";

export function createWindows(_deps: WindowsDeps): AppWindows {
  return notImplemented("g6");
}
