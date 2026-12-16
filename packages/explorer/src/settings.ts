import { setting, settingsGroup } from "@kedalion/contract";
import { z } from "zod";

/** Defaults of `explorer.nestingPatterns` (explorer.md "Nesting"). */
export const DEFAULT_NESTING_PATTERNS: Record<string, string> = {
  "*.ts": "${capture}.js",
  "*.js": "${capture}.js.map, ${capture}.min.js, ${capture}.d.ts",
  "*.jsx": "${capture}.js",
  "*.tsx": "${capture}.ts",
  "tsconfig.json": "tsconfig.*.json",
  "package.json": "package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lockb, bun.lock",
};

export const DEFAULT_EXCLUDE = ["**/.git", "**/.DS_Store", "**/Thumbs.db"];

const stars = (s: string) => s.split("*").length - 1;

const nestingPatterns = z
  .record(z.string(), z.string().max(500))
  .superRefine((rec, ctx) => {
    const keys = Object.keys(rec);
    if (keys.length > 100) ctx.addIssue({ code: "custom", message: "At most 100 entries." });
    for (const [rawKey, value] of Object.entries(rec)) {
      const key = rawKey.trim();
      if (key.length < 1 || key.length > 200) ctx.addIssue({ code: "custom", path: [rawKey], message: "Key must be 1-200 characters." });
      if (stars(key) > 1) ctx.addIssue({ code: "custom", path: [rawKey], message: "At most one * in the key." });
      if (value.split(",").some((part) => stars(part) > 1)) {
        ctx.addIssue({ code: "custom", path: [rawKey], message: "At most one * in each comma part." });
      }
    }
  })
  .transform((rec) => Object.fromEntries(Object.entries(rec).map(([k, v]) => [k.trim(), v])));

const fileAssociation = z.strictObject({
  pattern: z
    .string()
    .min(1)
    .max(100)
    .refine((s) => !s.includes("/") && !s.includes("\\"), "No slash in a pattern."),
  as: z
    .string()
    .transform((s) => s.replace(/^\./, "").toLowerCase())
    .pipe(z.string().regex(/^[a-z0-9]{1,16}$/)),
});

const readingWidth = z.union([
  z.enum(["comfortable", "full"]),
  z.string().regex(/^\d{1,3}%$/).refine((s) => {
    const n = Number.parseInt(s, 10);
    return n >= 50 && n <= 100;
  }, "Percent must be 50-100."),
  z.number().int().min(40).max(120),
]);

/** Settings group `explorer`: flat dotted key names, exactly as in explorer.md "Settings". */
export const explorerGroup = {
  explorer: settingsGroup("explorer", {
    previewTabs: setting(z.boolean(), { label: "Preview tabs", default: true }),
    autoReveal: setting(z.boolean(), { label: "Reveal the active file in the tree", default: false }),
    breadcrumbs: setting(z.boolean(), { label: "Breadcrumbs", default: true }),
    compactFolders: setting(z.boolean(), { label: "Compact folders", default: true }),
    fileNesting: setting(z.boolean(), { label: "File nesting", default: false }),
    nestingPatterns: setting(nestingPatterns, { label: "Nesting patterns", default: DEFAULT_NESTING_PATTERNS }),
    exclude: setting(z.array(z.string().min(1).max(200)).max(100), { label: "Exclude", default: DEFAULT_EXCLUDE }),
    sortOrder: setting(z.enum(["default", "mixed", "filesFirst", "type", "modified"]), { label: "Sort order", default: "default" }),
    confirmDelete: setting(z.boolean(), { label: "Confirm delete", default: true }),
    confirmDragDrop: setting(z.boolean(), { label: "Confirm drag and drop", default: false }),
    showHidden: setting(z.boolean(), { label: "Show excluded entries", default: false }),
    restoreTabs: setting(z.boolean(), { label: "Restore tabs", default: true }),
    autoSave: setting(z.enum(["off", "afterDelay", "onFocusChange"]), { label: "Auto save", default: "afterDelay" }),
    trimTrailingWhitespace: setting(z.boolean(), { label: "Trim trailing whitespace", default: false }),
    insertFinalNewline: setting(z.boolean(), { label: "Insert final newline", default: false }),
    confirmCloseDirty: setting(z.boolean(), { label: "Confirm closing unsaved tabs", default: true }),
    sidebarSide: setting(z.enum(["left", "right"]), { label: "Sidebar side", default: "left" }),
    fileAssociations: setting(z.array(fileAssociation).max(100), { label: "File associations", default: [] }),
    gitDecorations: setting(z.boolean(), { label: "Git decorations", default: true }),
    diffMode: setting(z.enum(["inline", "split"]), { label: "Diff mode", default: "inline" }),
    "markdown.defaultMode": setting(z.enum(["rich", "source"]), { label: "Markdown mode", default: "rich" }),
    "markdown.readingWidth": setting(readingWidth, { label: "Markdown reading width", default: "70%" }),
    "markdown.mermaid": setting(z.boolean(), { label: "Render Mermaid", default: true }),
    "markdown.toc": setting(z.boolean(), { label: "Markdown outline", default: true }),
    curlEnvironment: setting(z.string().max(64), { label: "Curl environment", default: "" }),
  }),
};

/** Settings group `editor`: options of every CodeMirror editor. */
export const editorGroup = {
  editor: settingsGroup("editor", {
    tabSize: setting(z.number().int().min(1).max(8), { label: "Tab size", default: 4 }),
    insertSpaces: setting(z.boolean(), { label: "Insert spaces", default: true }),
    wordWrap: setting(z.boolean(), { label: "Word wrap", default: true }),
    lineNumbers: setting(z.boolean(), { label: "Line numbers", default: true }),
    highlightActiveLine: setting(z.boolean(), { label: "Highlight active line", default: true }),
    renderWhitespace: setting(z.enum(["none", "selection", "all"]), { label: "Render whitespace", default: "none" }),
    bracketMatching: setting(z.boolean(), { label: "Bracket matching", default: true }),
    autoCloseBrackets: setting(z.boolean(), { label: "Auto close brackets", default: true }),
    cursorStyle: setting(z.enum(["underline", "line", "block"]), { label: "Cursor style", default: "underline" }),
    cursorBlink: setting(z.boolean(), { label: "Cursor blink", default: false }),
    fontSize: setting(z.number().min(8).max(32), { label: "Font size", default: 12.5 }),
    syntaxTheme: setting(z.enum(["nocturne", "nocturne-tinted", "monokai", "monokai-dimmed", "monokai-pro", "monokai-machine", "monokai-octagon", "dracula", "dracula-soft", "classic", "solarized"]), { label: "Syntax theme", default: "nocturne" }),
  }),
};
