/**
 * Node-free wire types of the `dashboard` module, shared by the server (`@kedalion/dashboard/types`
 * re-exports them) and the web view (`packages/view-dashboard`, `import type` only).
 */

// --- config schema (dashboard.md L15) -------------------------------------------------------

export type PanelConfig = Record<string, unknown>;
/** `string[]` for `list` and `labels`; `YYYY-MM-DD` or "" for `date`; everything else its own type. */
export type FieldType = "string" | "text" | "boolean" | "enum" | "number" | "list" | "date" | "folder" | "labels";

export interface PanelField {
  key: string;
  type: FieldType;
  default: unknown;
  /** Old keys read when `key` is absent. */
  aliases?: readonly string[];
  /** Default 200 for `string`, 4000 for `text`. Over-length -> default. */
  maxLength?: number;
  /** Numbers are clamped. */
  min?: number;
  max?: number;
  integer?: boolean;
  /** Allowed values of an `enum` or of the items of a `list`. */
  values?: readonly (string | number)[];
  /** Vault-held: the config value is "" or `{"$vault": "<ref>"}`. */
  secret?: true;
  /** Not shown in the generic form. */
  hidden?: true;
  format?: "http-url" | "regex";
  /** Option source id feeding the form's picker; resolved by route `dashboard.options`. */
  options?: string;
}

export interface VaultRef {
  $vault: string;
}

// --- panel kinds (dashboard.md L16, L280-290) -----------------------------------------------

export type PanelCategory = "core" | "github" | "jira" | "calendar" | "feeds" | "misc" | "timesheet" | "daily";

/** Title, description and icon are keys derived from `id` in the English file and the UI (P4). */
export interface PanelKind {
  id: string;
  category: PanelCategory;
  size: { w: number; h: number; minW: number; minH: number };
  fields: readonly PanelField[];
  /** Collector source id the panel subscribes to; absent = no polled data. */
  source?: string;
  /** Default true. */
  pauseOffscreen?: boolean;
  /** Default true. */
  allowMultiple?: boolean;
}

/** Reply of route `dashboard.kinds` `{}` (P4b-1 g2): every panel kind, in catalog order. */
export interface KindsReply {
  kinds: PanelKind[];
}

/** One picker entry of route `dashboard.options` `{id, config?}` -> `{options: DashboardOption[]}` (P4b-1 g2). */
export interface DashboardOption {
  value: string;
  label: string;
}

// --- connections (dashboard.md L40-53) ------------------------------------------------------

export type ConnectionType = "github" | "jira" | "todoist";

export interface PublicConnection {
  id: string;
  type: ConnectionType;
  name: string;
  baseUrl: string;
  user?: string;
  hasToken: boolean;
}

export type ConnectionTest = { ok: true; user?: string } | { ok: false; error: { code: string; message: string } };

// --- layouts (dashboard.md L30-38) ----------------------------------------------------------

export interface LayoutItem {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  icon?: string;
  collapsed?: boolean;
  config?: PanelConfig;
}

export interface LayoutState {
  active: string;
  layouts: { id: string; name: string; items: LayoutItem[] }[];
}

export interface Preset {
  id: string;
  name: string;
  kind: string;
  config?: PanelConfig;
  title?: string;
  icon?: string;
  w: number;
  h: number;
}

// --- settings (dashboard.md L58-73) ---------------------------------------------------------

/** `config.dashboard.*` with defaults applied: URLs without trailing slash, bad regexes replaced by their default. */
export interface DashboardSettings {
  github: { botLogin: string; rcMarker: string; keepApprovalsRepos: string[]; policyCheckPattern: string };
  tickets: {
    columns: string[];
    autoMoveColumns: { openPr: string; readyToMerge: string; merged: string };
    jiraStatusMap: Record<string, string>;
    referencePattern: string;
    referenceLabel: string;
  };
  endpoints: { weatherGeocode: string; weatherForecast: string; fxDaily: string; fxLive: string };
  spellcheck: { server: string };
}

// --- collectors (collectors/src/routes.ts:52-62) --------------------------------------------

/** Payload of topic `collectorState.<key>`; data comes on `collector.<key>`. */
export type SourceState =
  | { ok: true; fetchedAt: number }
  | { ok: false; error: { code: string; message: string }; fetchedAt: number | null };
