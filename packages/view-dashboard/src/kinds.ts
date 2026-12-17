import { dashboardDialogsStrings as S } from "@kedalion/strings";

const SPECIAL: Record<string, string> = { github: "GitHub", prs: "PRs", pr: "PR", rss: "RSS", url: "URL", json: "JSON", jira: "Jira", fx: "FX" };

/** Default title of a kind: the catalog title, else its id in words. */
export function kindTitle(id: string): string {
  const catalog = S.kinds[id]?.[0];
  if (catalog) return catalog;
  const words = id.split("-").map((w) => SPECIAL[w] ?? w);
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const CATEGORY_ICON: Record<string, string> = {
  core: "dashboard",
  github: "pr",
  jira: "issue",
  calendar: "calendar",
  feeds: "rss",
  misc: "box",
  timesheet: "clock",
  daily: "star",
};

const KIND_ICON: Record<string, string> = {
  tickets: "ticket", pods: "box", containers: "box",
  "github-prs": "pr", "github-pr-query": "pr", "github-issues": "issue", "github-actions": "rocket", "github-notifications": "bell",
  "github-releases": "tag", "github-overview": "star", "github-tracked": "bookmark",
  "jira-issues": "list", "jira-count": "hash", "jira-sprint": "layers",
  clock: "clock", calendar: "calendar", sprint: "timer", countdowns: "timer", agenda: "calendar",
  weather: "sun", rss: "rss", "exchange-rate": "dollar",
  links: "link", notes: "pencil", "url-health": "pulse", "json-metric": "braces", system: "cpu", "notification-log": "bell",
  formatters: "code", spellcheck: "spell", timesheet: "chart",
  meeting: "users", todo: "check", scratchpad: "pencil", snippets: "copy", "focus-timer": "timer",
};

/** Icon of a kind: its own entry first, then its category's. */
export const kindIcon = (category: string, kind = ""): string => KIND_ICON[kind] ?? CATEGORY_ICON[category] ?? "box";

export const PANEL_ICONS = [
  "dashboard", "ticket", "pr", "issue", "box", "container", "calendar", "clock", "chart", "rss", "sun", "timer", "pencil", "pulse",
  "star", "bookmark", "link", "bell", "bot", "globe", "terminal", "db", "cloud", "rocket", "mail", "tag", "users", "layers",
  "dollar", "spell", "check", "list", "hash", "braces", "cpu", "copy", "code",
] as const;

const LEGACY_ICON: Record<string, string> = { "git-branch": "branch", "git-pull-request": "pr", database: "db", loop: "refresh", folder: "folder" };

/** A saved icon name that exists in the sprite (1.x names mapped); undefined when it does not. */
export function knownIcon(name: string): string | undefined {
  const n = LEGACY_ICON[name] ?? name;
  return !n || globalThis.document?.getElementById(`i-${n}`) ? n || undefined : undefined;
}
