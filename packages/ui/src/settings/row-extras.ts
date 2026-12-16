export type RowKind =
  | "switch"
  | "number"
  | "select"
  | "segmented"
  | "text"
  | "args"
  | "list"
  | "map"
  | "records"
  | "custom";

export type Getter = (key: string) => unknown;
export type ApprovalItem = { key: string; entry?: string };

export type CustomContext = {
  key: string;
  value: unknown;
  get: Getter;
  save(value: unknown): Promise<void>;
};

/** Row metadata the schema does not carry. A key without an entry is built from its JSON schema alone. */
export type RowExtra = {
  description?: string;
  /** Page id; default: the first key segment (see `pageOf`). */
  page?: string;
  /** Section heading on the page; default: the schema group name. */
  group?: string;
  kind?: RowKind;
  options?: string[];
  optionLabels?: Record<string, string>;
  min?: number;
  max?: number;
  step?: number;
  rangeLabel?: string;
  placeholder?: string;
  columns?: { key: string; label: string }[];
  keyLabel?: string;
  valueLabel?: string;
  when?: (get: Getter) => boolean;
  /** A reason when the choice cannot be picked now; the choice stays listed but disabled. */
  blocked?: (choice: string, get: Getter) => string | undefined;
  /** True when the unapproved item belongs to this row (`config.approvals.get`). */
  approval?: (item: ApprovalItem, value: unknown) => boolean;
  /** Overrides the "stored value differs from the default" test. */
  modified?: (value: unknown, def: unknown) => boolean;
  /** Shows "Overridden at start" (for example `--port` or `KEDALION_PORT`). */
  overridden?: (value: unknown) => boolean;
  /** Other setting keys the row also edits; shown after the key. */
  alsoIds?: string[];
  custom?: (host: HTMLElement, ctx: CustomContext) => (() => void) | void;
};

export const rowExtras: Record<string, RowExtra> = {};

/** Adds row metadata; returns a function that removes it again. */
export function registerRowExtras(map: Record<string, RowExtra>): () => void {
  const keys = Object.keys(map);
  for (const k of keys) rowExtras[k] = map[k] as RowExtra;
  return () => {
    for (const k of keys) if (rowExtras[k] === map[k]) delete rowExtras[k];
  };
}

/** An approval match by the key prefix of the spec table (`claudeCommand:`, `profile:`, ...). */
export const approvalPrefix =
  (prefix: string) =>
  (item: ApprovalItem): boolean =>
    item.key.startsWith(prefix);

/** An approval match for a hook: the key is the trimmed command itself. */
export const approvalHook = (item: ApprovalItem, value: unknown): boolean =>
  typeof value === "string" && item.key === value.trim();

/** First key segments that live on a child page instead of the page named like the segment. */
const PAGE_ALIASES: Record<string, string> = {
  links: "browser.links",
  integrations: "browser.integrations",
  editor: "explorer.editor",
  usage: "agents.usage",
};

export function pageOf(key: string): string {
  const extra = rowExtras[key]?.page;
  if (extra) return extra;
  const first = key.split(".")[0] ?? key;
  return PAGE_ALIASES[first] ?? first;
}

export const builtinExtras: Record<string, RowExtra> = {
  "appearance.depth": {
    kind: "segmented",
    blocked: (choice, get) =>
      choice === "paper" && get("appearance.nightShift") === true
        ? "Night shift is on and needs a dark depth. Turn Night shift off first."
        : undefined,
  },
};
registerRowExtras(builtinExtras);
