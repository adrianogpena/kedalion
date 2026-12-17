import { approvalPrefix, type RowExtra } from "../../../ui/src/settings/row-extras";
import { browserSettingsStrings as S } from "@kedalion/strings";
import type { BrowserSettingsDeps } from "./deps";
import { profilesControl } from "./profiles";
import { sameScopes, scopesControl, systemBrowserControl } from "./links";

export const BROWSER_PAGE = "browser";
export const LINKS_PAGE = "browser.links";
export const INTEGRATIONS_PAGE = "browser.integrations";

export const BROWSER_KEYS = [
  "browser.maxTabs",
  "browser.executable",
  "browser.home",
  "browser.hideAutomation",
  "browser.ignoreLocalCertErrors",
  "browser.agentTools",
  "browser.searchUrl",
  "browser.knowledgeSites",
  "browser.profiles",
] as const;

export const LINKS_KEYS = ["links.openIn", "links.scopes", "general.browser"] as const;

export const INTEGRATIONS_KEYS = [
  "integrations.jira.hostPattern",
  "integrations.jira.issueKeyPattern",
  "integrations.jira.browsePath",
  "integrations.zephyr.apiUrlPattern",
  "integrations.zephyr.cycleKeyPattern",
  "integrations.zephyr.playerPath",
] as const;

/** Row metadata of the `browser.*`, `links.*`, `general.browser` and `integrations.*` settings. */
export function browserExtras(deps: BrowserSettingsDeps = {}): Record<string, RowExtra> {
  const D = S.desc;
  const G = S.groups;
  const P = S.placeholders;
  const browser = (description: string, more: RowExtra = {}): RowExtra => ({ page: BROWSER_PAGE, group: G.browser, description, ...more });
  const integration = (group: string, description: string, placeholder?: string): RowExtra => ({
    page: INTEGRATIONS_PAGE,
    group,
    description,
    ...(placeholder ? { placeholder } : {}),
  });
  return {
    "browser.maxTabs": browser(D.maxTabs, { kind: "number" }),
    "browser.executable": browser(D.executable, { placeholder: P.executable, approval: approvalPrefix("browserExecutable:") }),
    "browser.home": browser(D.home, { placeholder: P.home }),
    "browser.hideAutomation": browser(D.hideAutomation),
    "browser.ignoreLocalCertErrors": browser(D.ignoreLocalCertErrors),
    "browser.agentTools": browser(D.agentTools),
    "browser.searchUrl": browser(D.searchUrl),
    "browser.knowledgeSites": { page: BROWSER_PAGE, group: G.knowledge, description: D.knowledgeSites },
    "browser.profiles": {
      page: BROWSER_PAGE,
      group: G.knowledge,
      kind: "custom",
      description: D.profiles,
      custom: profilesControl(),
      modified: (value) => !Array.isArray(value) || value.length > 0,
    },
    "links.openIn": { page: LINKS_PAGE, group: G.links, kind: "select", optionLabels: S.openInLabels, description: D.openIn },
    "links.scopes": {
      page: LINKS_PAGE,
      group: G.links,
      kind: "custom",
      description: D.scopes,
      custom: scopesControl(deps),
      modified: (value, def) => !sameScopes(value, def),
    },
    "general.browser": {
      page: LINKS_PAGE,
      group: G.system,
      kind: "custom",
      description: D.systemBrowser,
      custom: systemBrowserControl(),
      approval: approvalPrefix("externalBrowser:"),
    },
    "integrations.jira.hostPattern": integration(G.jira, D.jiraHost, P.jiraHost),
    "integrations.jira.issueKeyPattern": integration(G.jira, D.jiraIssueKey),
    "integrations.jira.browsePath": integration(G.jira, D.jiraBrowsePath),
    "integrations.zephyr.apiUrlPattern": integration(G.zephyr, D.zephyrApi, P.zephyrApi),
    "integrations.zephyr.cycleKeyPattern": integration(G.zephyr, D.zephyrCycleKey),
    "integrations.zephyr.playerPath": integration(G.zephyr, D.zephyrPlayer),
  };
}
