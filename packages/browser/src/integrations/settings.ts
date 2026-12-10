// Integration settings (`integrations.jira.*`, `integrations.zephyr.*`) and the pattern helpers of the Jira and Zephyr tools.
// Spec: browser.md L349-369. The nested groups carry `.prefault({})` like the agents module's nested groups.
import { type GroupShape, setting, settingsGroup } from "@kedalion/contract";
import { z } from "zod";

export interface IntegrationsConfig {
  jira: { hostPattern: string; issueKeyPattern: string; browsePath: string };
  zephyr: { apiUrlPattern: string; cycleKeyPattern: string; playerPath: string };
}

export const INTEGRATION_DEFAULTS: IntegrationsConfig = {
  jira: { hostPattern: "*.atlassian.net", issueKeyPattern: "^[A-Z][A-Z0-9]+-\\d+$", browsePath: "/browse/<KEY>" },
  zephyr: { apiUrlPattern: "", cycleKeyPattern: "^[A-Z][A-Z0-9]+-R\\d+$", playerPath: "/testPlayer/<KEY>" },
};

export function validRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

const regexString = () => z.string().refine(validRegex, "Not a valid regular expression");

/** Glob (`*` = any text, case-insensitive, anchored) as a RegExp; every other character is literal. */
export function globToRegExp(glob: string): RegExp {
  const body = glob
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}$`, "i");
}

/** Whether the host of `url` matches the glob; an empty glob matches nothing. */
export function hostMatches(url: string, hostGlob: string): boolean {
  if (!hostGlob.trim()) return false;
  try {
    return globToRegExp(hostGlob.trim()).test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The key of a URL path built from `template` (`<KEY>` = one path segment); undefined unless it matches `keyPattern`. */
export function keyFromUrl(url: string, template: string, keyPattern: string): string | undefined {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return undefined;
  }
  const source = template
    .split("<KEY>")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("([^/?#]+)");
  const m = new RegExp(source).exec(path);
  const key = m?.[1] ? decodeURIComponent(m[1]) : undefined;
  if (!key || !validRegex(keyPattern) || !new RegExp(keyPattern).test(key)) return undefined;
  return key;
}

/** Group shape for `ModuleDef.settings`: `{ integrations: { jira: {...}, zephyr: {...} } }`. */
export function integrationsSettings(): GroupShape {
  const d = INTEGRATION_DEFAULTS;
  return {
    integrations: settingsGroup("integrations", {
      jira: settingsGroup("jira", {
        hostPattern: setting(z.string(), { label: "Jira host pattern (glob; empty = off)", default: d.jira.hostPattern }),
        issueKeyPattern: setting(regexString(), { label: "Jira issue key pattern (regex)", default: d.jira.issueKeyPattern }),
        browsePath: setting(z.string(), { label: "Jira browse path template", default: d.jira.browsePath }),
      }).prefault({}),
      zephyr: settingsGroup("zephyr", {
        apiUrlPattern: setting(z.string(), { label: "Zephyr API URL pattern (glob; empty = off)", default: d.zephyr.apiUrlPattern }),
        cycleKeyPattern: setting(regexString(), { label: "Zephyr cycle key pattern (regex)", default: d.zephyr.cycleKeyPattern }),
        playerPath: setting(z.string(), { label: "Zephyr test player path template", default: d.zephyr.playerPath }),
      }).prefault({}),
    }),
  };
}

/** Reads `config.integrations.*` from a config snapshot, defaults applied for missing or invalid values. */
export function readIntegrationsConfig(config: Record<string, unknown>): IntegrationsConfig {
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const root = obj(config?.integrations);
  const j = obj(root.jira);
  const z2 = obj(root.zephyr);
  const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
  const rx = (v: unknown, d: string) => (typeof v === "string" && validRegex(v) ? v : d);
  const d = INTEGRATION_DEFAULTS;
  return {
    jira: {
      hostPattern: str(j.hostPattern, d.jira.hostPattern),
      issueKeyPattern: rx(j.issueKeyPattern, d.jira.issueKeyPattern),
      browsePath: str(j.browsePath, d.jira.browsePath) || d.jira.browsePath,
    },
    zephyr: {
      apiUrlPattern: str(z2.apiUrlPattern, d.zephyr.apiUrlPattern),
      cycleKeyPattern: rx(z2.cycleKeyPattern, d.zephyr.cycleKeyPattern),
      playerPath: str(z2.playerPath, d.zephyr.playerPath) || d.zephyr.playerPath,
    },
  };
}
