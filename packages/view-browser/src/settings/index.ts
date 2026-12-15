import { registerSettingsPage } from "../../../ui/src/core/registry";
import { registerRowExtras } from "../../../ui/src/settings/row-extras";
import { browserSettingsStrings as S } from "@kedalion/strings";
import { mountClearData } from "./clear-data";
import type { BrowserSettingsDeps } from "./deps";
import { mountSiteKnowledge } from "./knowledge";
import { BROWSER_KEYS, BROWSER_PAGE, INTEGRATIONS_KEYS, INTEGRATIONS_PAGE, LINKS_KEYS, LINKS_PAGE, browserExtras } from "./rows";
import "../css/settings.css";

export { BROWSER_KEYS, BROWSER_PAGE, INTEGRATIONS_KEYS, INTEGRATIONS_PAGE, LINKS_KEYS, LINKS_PAGE } from "./rows";

/** The Browser page below its key rows. */
function mountBrowserPage(el: HTMLElement): () => void {
  const knowledge = document.createElement("div");
  const data = document.createElement("div");
  el.append(knowledge, data);
  const stopKnowledge = mountSiteKnowledge(knowledge);
  const stopData = mountClearData(data);
  return () => {
    stopKnowledge();
    stopData();
    knowledge.remove();
    data.remove();
  };
}

/** Settings pages Browser, Links and Integrations with their row extras. Returns the unregister. Spec: browser.md L349-368, L383-387. */
export function registerBrowserSettings(deps: BrowserSettingsDeps = {}): () => void {
  const offs = [
    registerRowExtras(browserExtras(deps)),
    registerSettingsPage({ id: BROWSER_PAGE, title: S.browserTitle, keys: [...BROWSER_KEYS], mount: mountBrowserPage }),
    registerSettingsPage({ id: LINKS_PAGE, title: S.linksTitle, parent: BROWSER_PAGE, keys: [...LINKS_KEYS] }),
    registerSettingsPage({ id: INTEGRATIONS_PAGE, title: S.integrationsTitle, parent: BROWSER_PAGE, keys: [...INTEGRATIONS_KEYS] }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
