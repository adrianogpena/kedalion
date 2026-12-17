// g17: module wiring (packages/browser/src/module.ts, g17 only), tool set, integration tests, opt-in real-browser smoke.
// Spec: browser.md L245-253 (readOnlyHint list), L403-435 (§ Port list, § Not ported, § From the brief); lifecycle.md L41-53 (quit: browser stops,
// browser_step rows deleted on clean quit), L76, L87-88 (restore); mcp-data.md L53 (one registry, server key kedalion-browser: module id "browser").
// Real: core `defineModule` registry.ts:55 (tools need readOnlyHint), ModuleDef registry.ts:34; mcp `setInstructions` status.ts:8.
import type { AnyTool } from "@kedalion/core";
import type { BrowserConfig, PageToolDeps } from "../types";
import { createStepLog, createStepsTools, wrapWithSteps, type StepLog } from "./g10";
import { createKnowledgeTools } from "./g10";
import { createBrowserStores, readBrowserConfig, type BrowserStores } from "./g1";
import { createContentTools } from "./g11";
import { createDebugState, createDebugTools, type DebugState } from "./g12";
import { createNetworkTools, createStateTools } from "./g13";
import { createIntegrationTools } from "./g14";
import { createReadTools, createTabTools } from "./g8";
import { createActTools } from "./g9";
import { browserError } from "./g1";
import type { BrowserTicketPort } from "./g15";
import type { ServiceHooks } from "./g5";

/** Set by P3 (agents) before the module starts; the defaults are unknown titles and no live launch. */
export interface BrowserRuntimeOptions {
  titleOf?(launchId: string): string | undefined;
  isLaunchLive?(launchId: string): boolean;
  /** Ticket issuer of the core socket layer; without it the socket tickets throw `notReady`. */
  tickets?: BrowserTicketPort;
}

let hooks: ServiceHooks = {};
/** Test seam: launch, connect, lock and executable hooks of the service the module builds at start. */
export function setBrowserServiceHooks(h: ServiceHooks): void {
  hooks = h;
}
export const browserServiceHooks = (): ServiceHooks => hooks;

let options: BrowserRuntimeOptions = {};
export function setBrowserRuntimeOptions(o: BrowserRuntimeOptions): void {
  options = o;
}
export const browserRuntimeOptions = (): BrowserRuntimeOptions => options;

/** What the module's `start` binds for the tools, which are built before the database exists. */
export interface BrowserRuntime {
  stores: BrowserStores;
  stepLog: StepLog;
  config(): Record<string, unknown>;
}

let bound: BrowserRuntime | undefined;
export function bindBrowserRuntime(r: BrowserRuntime | undefined): void {
  bound = r;
}
const runtime = (): BrowserRuntime => {
  if (!bound) throw browserError("browser_unavailable", "The browser module has not started");
  return bound;
};

/** The one debugger state of the module: tools hold it, `start` attaches tabs to it. */
export const browserDebugState: DebugState = createDebugState();

function lazy<T extends object>(get: () => T): T {
  return new Proxy({} as T, {
    get(_t, key) {
      const target = get() as Record<PropertyKey, unknown>;
      const v = target[key];
      if (typeof v === "function") return (v as (...a: unknown[]) => unknown).bind(target);
      if (v && typeof v === "object") return lazy(() => (get() as Record<PropertyKey, object>)[key] as object);
      return v;
    },
  });
}

/** Tools that carry a quit-guard flag (browser.md L245-253): an in-flight call blocks quit. */
export const QUIT_GUARD_TOOLS: ReadonlySet<string> = new Set([
  "browser_click",
  "browser_type",
  "browser_fill",
  "browser_select",
  "browser_expand",
  "browser_open",
  "browser_navigate",
  "browser_eval",
  "browser_crawl",
  "browser_download",
  "browser_intercept",
]);

/** readOnlyHint = true (browser.md L247): the one list, applied to every tool whatever its group declared. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "browser_image",
  "browser_console",
  "browser_network",
  "browser_cookies",
  "browser_storage",
  "browser_breakpoint_list",
  "browser_scripts",
  "browser_steps_diff",
  "zephyr_cycle",
]);

const STEP_TOOLS = /^browser_steps/;

/** All browser MCP tools (acting tools wrapped by the step log), in a stable order. */
export function browserToolSet(deps: PageToolDeps): AnyTool[] {
  const stores = lazy(() => runtime().stores);
  const stepLog = lazy(() => runtime().stepLog);
  const settings = (): BrowserConfig => readBrowserConfig(bound?.config() ?? {});
  const config = (): Record<string, unknown> => bound?.config() ?? {};

  const recorded: AnyTool[] = [
    ...createTabTools(deps),
    ...createReadTools(deps),
    ...createActTools(deps),
    ...createContentTools(stores, deps),
    ...createDebugTools(browserDebugState, deps),
    ...createNetworkTools(deps),
    ...createStateTools(deps),
    ...createKnowledgeTools(stores, settings, deps),
    ...createIntegrationTools(config, deps),
  ];
  const own = createStepsTools(stepLog, deps);
  const all = [...wrapWithSteps(recorded.filter((t) => !STEP_TOOLS.test(t.name)), stepLog, deps.now), ...own];
  const names = new Set<string>();
  for (const t of all) {
    if (names.has(t.name)) throw new Error(`Duplicate browser tool: ${t.name}`);
    names.add(t.name);
  }
  return all.map(
    (t): AnyTool => ({
      ...t,
      annotations: { ...t.annotations, readOnlyHint: READ_ONLY_TOOLS.has(t.name) },
      ...(QUIT_GUARD_TOOLS.has(t.name) ? { quitGuard: () => undefined } : {}),
    }),
  );
}

/** Stores and step log of a database: what `start` binds. */
export function createRuntimeParts(db: Parameters<typeof createBrowserStores>[0], profiles?: Parameters<typeof createBrowserStores>[1]): { stores: BrowserStores; stepLog: StepLog } {
  return { stores: createBrowserStores(db, profiles), stepLog: createStepLog(db) };
}
