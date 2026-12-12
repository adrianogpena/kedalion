/** The Browser view package (P4c-1a). */
import { registerView } from "../../ui/src/core/registry";
import { mountBrowser } from "./host/view";
import { hostStrings } from "./strings/host";

export { mountBrowser, type BrowserHostDeps } from "./host/view";
export { registerBrowserCommands, type BrowserParts } from "./commands";

/** Registers the view `browser` (icon `globe`). Returns the unregister. */
export function registerBrowserView(): () => void {
  return registerView({ id: "browser", title: hostStrings.viewTitle, icon: "globe", mount: (el) => mountBrowser(el) });
}
