// Shared types of the browser family (P2b-2 skeleton). Fillers never edit this file; they add exports in their own src/ext/g<N>.ts.
// Spec: ~/.library/projects/kedalion/redesign/browser.md (sections named per type below).
import type { CdpSession, ConsoleLog, Emulation, InterceptRule, NetworkLog } from "@kedalion/cdp";
import type { ToastInput } from "@kedalion/core";

/** Tables owned by the browser module (migration of g1); the P3 importer reads this list. browser.md L336-348 (§ Stores). */
export const BROWSER_TABLES = ["browser_favorite", "browser_target", "browser_note", "browser_extractor", "browser_step"] as const;
export type BrowserTable = (typeof BROWSER_TABLES)[number];

/** browser.md L245-253 (§ readOnlyHint and error codes). Kind table in g1's `browserError`. */
export type BrowserErrorCode =
  | "no_tab"
  | "unknown_tab"
  | "not_owner"
  | "tabs_pinned"
  | "paused"
  | "dialog_open"
  | "not_found"
  | "ambiguous"
  | "not_actionable"
  | "invalid_args"
  | "invalid_url"
  | "timeout"
  | "nav_failed"
  | "login_required"
  | "browser_unavailable"
  | "exists";

/** Caller id: the launch id of the MCP session, `"user"` for the UI, null for an anonymous MCP call. browser.md L20-33, L423-435. */
export type Caller = string | null;
export type TabOwner = string; // launch id | "user" | "anonymous"
export type OpenedBy = "mcp" | "user" | "link";
export type ResolveKind = "read" | "act";
export type WaitReason = "dialog" | "login" | "bot";

/** One tab of the registry (in memory, mirrored to runtime_state `browser.tabs`). Ids `t<n>` by default, `tab_<8 chars>` in the app (see module.ts). */
export interface TabRecord {
  id: string;
  targetId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  owner: TabOwner;
  openedBy: OpenedBy;
  openedAt: number;
  lastUsedAt: number;
  /** Pinning launch id, `"user"`, or null. */
  pinned: string | null;
}

/** A tab as the view gets it: the record plus `favicon`, the owner `label` and a waiting page `dialog`. */
export interface TabInfoWire extends TabRecord {
  favicon?: string;
  label?: { text: string; ended: boolean };
  dialog?: boolean;
}

export interface FrameRef {
  id: string;
  url: string;
}

/** Per-tab capture (g3's EventStore). browser.md L255-266. */
export interface TabEvents {
  console: ConsoleLog;
  network: NetworkLog;
  bytes(): number;
}

/** Values of the `browser.*` settings group (g1). browser.md L349-369. */
export interface BrowserConfig {
  maxTabs: number;
  executable: string;
  home: string;
  hideAutomation: boolean;
  ignoreLocalCertErrors: boolean;
  agentTools: boolean;
  knowledgeSites: string[];
  /** Setting lines `Name = URL-prefix ...`; parse with `parseProfiles`. */
  profiles: string[];
  searchUrl: string;
}

export type BrowserState = "stopped" | "starting" | "running" | "failed";

export interface BrowserStatus {
  state: BrowserState;
  error?: string;
  capabilities?: { channel: string; devtoolsFrontend: boolean; trace: boolean };
}

/** Events the service pushes to the view socket (g15) and to listeners. browser.md L389-402 (§ UI RPC and sockets). */
export type BrowserEvent =
  | { type: "tabs"; tabs: TabInfoWire[]; active: string | undefined }
  | { type: "console"; tab: string; entry: unknown }
  | { type: "network"; tab: string; entry: unknown }
  | { type: "logsCleared"; tab: string; kind: "console" | "network" }
  | { type: "preserve"; tab: string; on: boolean }
  | { type: "dialog"; tab: string; kind: string; message: string; defaultPrompt?: string }
  | { type: "fileChooser"; tab: string; id: string; multiple: boolean }
  | { type: "select"; tab: string; id: string; options: unknown[] }
  | { type: "download"; tab?: string; path: string; state: "done" | "failed"; error?: string }
  | { type: "emulation"; tab: string; emulation: Emulation | null }
  | { type: "clipboard"; text: string }
  | { type: "contextmenu"; tab: string; x: number; y: number; info: unknown }
  | { type: "paused"; tab: string; paused: boolean; reason?: string }
  | { type: "notice"; text: string }
  | { type: "error"; message: string };

/** What the service needs from the app; P3 fills `titleOf`/`isLaunchLive` from agents (LaunchLookup has only `cwdOf`). */
export interface BrowserServiceDeps {
  db: import("@kedalion/core").Db;
  home: string;
  downloadsDir: () => string;
  settings: () => BrowserConfig;
  isApproved: (key: string) => boolean;
  notify: (view: string, toast: ToastInput) => void;
  log: import("@kedalion/core").ModuleLog;
  titleOf: (launchId: string) => string | undefined;
  isLaunchLive: (launchId: string) => boolean;
  now: () => number;
  /** Tab id generator, see RegistryOptions.newId. */
  newTabId?: (n: number) => string;
}

/** The running browser (g5). Tools (g8-g14), routes (g16) and the socket (g15) call exactly these. browser.md L20-73, L277-298. */
export interface BrowserService {
  ready(): Promise<void>;
  stop(opts?: { clean?: boolean }): Promise<void>;
  status(): BrowserStatus;
  resolveTab(caller: Caller, tab: string | undefined, kind: ResolveKind): TabRecord;
  /** Throws `dialog_open` / `paused` for the tab. */
  guard(tabId: string): void;
  setPausedProbe(fn: (tabId: string) => boolean): void;
  /** Paused state of a tab from the probe, with the reason `notifyPaused` last gave. */
  pausedInfo(id: string): { paused: boolean; reason?: string };
  /** Records the reason and emits the `paused` event to the viewers. */
  notifyPaused(id: string, paused: boolean, reason?: string): void;
  list(): TabRecord[];
  /** `list()` plus `label`, `dialog` and `favicon` for the view. */
  tabInfos(): TabInfoWire[];
  /** `browser.searchUrl`. */
  searchUrl(): string;
  active(): string | undefined;
  openTab(caller: Caller, url: string, opts?: { activate?: boolean; openedBy?: OpenedBy; newTab?: boolean }): Promise<{ tab: TabRecord; reused: boolean }>;
  navigate(id: string, url: string): Promise<string | undefined>;
  back(id: string): Promise<void>;
  forward(id: string): Promise<void>;
  reload(id: string): Promise<void>;
  stopLoading(id: string): Promise<void>;
  activate(id: string): Promise<void>;
  close(caller: Caller, id: string, force: boolean): Promise<void>;
  closeStale(opts?: { only?: "ended" }): Promise<string[]>;
  pin(caller: Caller, id: string, on: boolean, force: boolean): void;
  session(id: string): CdpSession;
  frames(id: string): FrameRef[];
  frameSession(id: string, frameId: string): CdpSession;
  events(id: string): TabEvents | undefined;
  emulation(id: string): Emulation | null;
  setEmulation(id: string, e: Emulation | null): Promise<void>;
  rules(): readonly InterceptRule[];
  setRules(rules: InterceptRule[]): Promise<void>;
  pendingDialog(id: string): { kind: string; message: string; defaultPrompt?: string } | undefined;
  answerDialog(id: string, accept: boolean, promptText?: string): Promise<void>;
  rememberChooser(tab: string, backendNodeId: number): string;
  takeChooser(id: string): { tab: string; backendNodeId: number } | undefined;
  rememberSelect(tab: string, nodeRef: string): string;
  takeSelect(id: string): { tab: string; nodeRef: string } | undefined;
  notifyWaiting(tabId: string, reason: WaitReason): void;
  setViewerShows(tabId: string | null): void;
  profileWarning(caller: Caller): string;
  launchEnded(launchId: string): void;
  restoreTabs(): Promise<void>;
  clearSavedTabs(): void;
  clearSiteData(): Promise<{ freedBytes: number }>;
  scheduleClipboardSync(): void;
  onEvent(cb: (e: BrowserEvent) => void): () => void;
  onTabAttach(cb: (id: string, session: CdpSession) => void | Promise<void>): () => void;
  downloadsDir(): string;
  /** Browser-level CDP client for trace and DevTools (g12, g15); undefined while not running. */
  client(): import("@kedalion/cdp").CdpClient | undefined;
  /** HTTP base of the running browser's debugging port (DevTools frontend assets); undefined when stopped or in pipe mode. */
  httpBase(): string | undefined;
  /** `<home>`: browser data root (profile, spill, traces). */
  home(): string;
}

/** Injected into every tool factory (g8-g14); g17 builds it. */
export interface PageToolDeps {
  titleOf(launchId: string): string | undefined;
  isLaunchLive(launchId: string): boolean;
  /** Site-knowledge hint for the caller and origin (g10); "" when none. */
  knowledgeHint(caller: Caller, origin: string): string;
  now(): number;
}
