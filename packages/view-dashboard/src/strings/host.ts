export const hostStrings = {
  layoutsLabel: "Layouts",
  defaultLayoutName: "Default",
  newLayout: "New layout",
  newLayoutDefault: "New",
  newLayoutTitle: "New layout",
  atMostLayouts: "At most 20 layouts.",
  layoutNameLabel: "Layout name",
  enterName: "Enter a name.",
  create: "Create",
  rename: "Rename",
  cancel: "Cancel",
  save: "Save",
  addPanel: "Add panel",
  connections: "Connections",
  layoutFull: "This layout is full (50 panels).",
  panelCount: (n: number) => `${n} of 50 panels`,
  editWide: " · editing is available at the wide layout",
  subscribedCount: (sub: number, all: number) => `Subscribed panels: ${sub} of ${all} (collapsed and scrolled-out panels pause)`,
  layoutMenu: "Layout menu",
  duplicate: "Duplicate",
  renameLayout: "Rename layout",
  deleteLayout: "Delete…",
  deleteLayoutTitle: (name: string) => `Delete "${name}"?`,
  deleteLayoutBody: "Its panels are removed.",
  delete: "Delete",
  lastLayout: "The last layout cannot be deleted",
  atMostHint: "At most 20 layouts",

  emptyTitle: "This layout has no panels",
  emptyText: "Add a panel, or start from a preset.",
  brokenBanner: "The saved layouts could not be read.",
  brokenText: "Showing an empty layout. Nothing is overwritten until you edit a layout.",
  loadFailed: "The layouts could not be loaded.",
  saveFailed: (m: string) => (m ? `The layouts could not be saved: ${m}` : "The layouts could not be saved."),
  retry: "Retry",

  collapse: "Collapse",
  expand: "Expand",
  panelMenu: "Panel menu",
  panelKeys: (title: string) => `${title}. Alt and arrow keys move, Alt Shift and arrow keys resize`,
  movedTo: (title: string, x: number, y: number, w: number, h: number) => `${title} at column ${x}, row ${y}, ${w} by ${h}`,
  unavailableTitle: "Not available",
  unavailableText: (kind: string) => `The panel kind "${kind}" is not available in this version.`,
  loading: "Loading…",
  notSetUp: "The connection is not set up.",
  notSetUpHint: "Open Configure to finish the set-up.",
  notSetUpSettings: "Set up a connection in Settings > Dashboard.",
  setUp: "Set up",
  noData: "No data",
  noDataHint: "The panel shows data again after the next successful refresh.",
  keepData: (text: string) => `${text} Showing the last data.`,
  sourceFailed: "The panel could not be refreshed.",

  menuRefresh: "Refresh",
  menuConfigure: "Configure…",
  menuRename: "Rename…",
  menuIcon: "Change icon…",
  menuPreset: "Save as preset…",
  menuRemove: "Remove",
  menuMoveTo: (name: string) => `Move to ${name}`,
  menuMoveGroup: "Move to layout",
  alreadyThere: (title: string) => `${title} is already there`,
  targetFull: "That layout is full",
  presetLimit: "Limit of 50 reached",

  renamePanelTitle: "Rename panel",
  renamePanelBody: "Leave empty to use the default title.",
  iconTitle: "Panel icon",
  iconDefault: "Default",
  presetTitle: "Save as preset",
  presetBody: "Name the preset (1 to 40 characters).",
  presetSaved: "Preset saved.",
  presetsFailed: "The preset could not be saved.",
  removed: (title: string) => `Removed ${title}. Ctrl+Z undoes it.`,
  moved: (name: string) => `Moved to ${name}.`,
  undone: "Undone",
  nothingToUndo: "Nothing to undo.",
  added: (title: string) => `Added ${title}.`,
  cannotAdd: "That panel cannot be added here.",
  addConnections: "Connections",
} as const;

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
