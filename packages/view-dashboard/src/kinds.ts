const SPECIAL: Record<string, string> = { github: "GitHub", prs: "PRs", pr: "PR", rss: "RSS", url: "URL", json: "JSON", jira: "Jira", fx: "FX" };

/** Default title of a kind: its id in words (the catalog titles live in the English file, P4c). */
export function kindTitle(id: string): string {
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

export const kindIcon = (category: string): string => CATEGORY_ICON[category] ?? "box";

export const PANEL_ICONS = [
  "dashboard", "ticket", "pr", "issue", "box", "container", "calendar", "clock", "chart", "rss", "sun", "timer", "pencil", "pulse",
  "star", "bookmark", "link", "bell", "bot", "globe", "terminal", "db", "cloud", "rocket", "mail", "tag", "users", "layers",
] as const;
