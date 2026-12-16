/** The Browser view package (P4c-1a, P4c-1b). */
import { declareCommands, registerView } from "../../ui/src/core/registry";
import { registerBrowserCommands } from "./commands";
import { mountBrowser } from "./host/view";
import { registerBrowserSettings } from "./settings";
import type { BrowserSettingsDeps } from "./settings/deps";
import { browserHostStrings as hostStrings } from "@kedalion/strings";

export { mountBrowser, type BrowserHostDeps } from "./host/view";
export { registerBrowserCommands, type BrowserParts } from "./commands";
export type { BrowserSettingsDeps } from "./settings/deps";

/** Registers the view `browser` (icon `globe`) and its Settings pages. Returns the unregister. */
export function registerBrowserView(opts?: BrowserSettingsDeps): () => void {
  const offSettings = registerBrowserSettings(opts);
  const offDeclared = declareCommands(() => registerBrowserCommands(() => undefined));
  const offView = registerView({ id: "browser", title: hostStrings.viewTitle, icon: "browser-window", mount: (el) => mountBrowser(el) });
  return () => {
    offView();
    offDeclared();
    offSettings();
  };
}
