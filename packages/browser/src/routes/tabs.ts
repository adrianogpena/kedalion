// Tab, file, eval, log, HAR, emulation, rule, status and ticket routes (g16). Spec: browser.md L389-395, L370-382, L383-388.
// OLD: kedalion/packages/view-browser/src/server/routes.ts.
import { resolveEmulation, type Emulation, type InterceptRule } from "@kedalion/cdp";
import { AppError, route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { getFiles } from "@kedalion/files";
import { z } from "zod";
import { MAX_RULES, exportHar } from "../ext/g13";
import { describeEval, evalType, runtimeEval } from "../ext/g7";
import { summarizeRequest } from "../decoders";
import { checkLocalFile, normaliseAddress, resolveAddress } from "../tools/common/address";
import type { BrowserService, TabRecord } from "../types";
import type { RouteDeps } from "./deps";
import { USER, badRequest, impl, tabOf, unknownTab } from "./helpers";

export const RULE_DELAY_MAX_MS = 60_000;

const id = z.string().min(1).max(40);
const none = z.strictObject({});
const ok = z.strictObject({ ok: z.literal(true) });
const tabRecord = z.looseObject({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  owner: z.string(),
  openedBy: z.string(),
  pinned: z.string().nullable(),
});
const opened = z.strictObject({ tab: tabRecord, reused: z.boolean() });
const logKind = z.enum(["console", "network"]);
const emulationShape = z.looseObject({
  preset: z.string().max(60).optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  dpr: z.number().optional(),
  mobile: z.boolean().optional(),
  userAgent: z.string().max(1000).optional(),
  locale: z.string().max(60).optional(),
  timezone: z.string().max(100).optional(),
  cacheDisabled: z.boolean().optional(),
  network: z.enum(["offline", "slow3g", "fast3g"]).optional(),
});
const ruleIn = z.looseObject({
  id: z.string().min(1).max(100),
  enabled: z.boolean().optional(),
  pattern: z.string().min(1).max(2000),
  action: z.enum(["block", "mock", "modify"]),
  status: z.number().int().min(100).max(599).optional(),
  contentType: z.string().max(200).optional(),
  body: z.string().max(1_000_000).optional(),
  delayMs: z.number().optional(),
  headers: z.record(z.string(), z.unknown()).optional(),
  hits: z.number().optional(),
});

export const tabsListRoute = route({ id: "browser.tabs.list", input: none, output: z.strictObject({ tabs: z.array(tabRecord), active: z.string().nullable() }) });
export const tabsOpenRoute = route({ id: "browser.tabs.open", input: z.strictObject({ url: z.string().max(8192).optional(), activate: z.boolean().optional() }), output: opened });
export const tabsCloseRoute = route({ id: "browser.tabs.close", input: z.strictObject({ id, force: z.boolean().optional() }), output: ok });
export const tabsCloseManyRoute = route({
  id: "browser.tabs.closeMany",
  input: z.strictObject({ ids: z.array(id).min(1).max(100), force: z.boolean().optional() }),
  output: z.strictObject({ closed: z.array(z.string()), errors: z.array(z.strictObject({ id: z.string(), code: z.string(), message: z.string() })) }),
});
export const tabsCloseStaleRoute = route({ id: "browser.tabs.closeStale", input: z.strictObject({ only: z.enum(["ended"]).optional() }), output: z.strictObject({ closed: z.array(z.string()) }) });
export const tabsActivateRoute = route({ id: "browser.tabs.activate", input: z.strictObject({ id }), output: ok });
export const tabsNavigateRoute = route({
  id: "browser.tabs.navigate",
  input: z.strictObject({ id, url: z.string().max(8192).optional(), action: z.enum(["back", "forward", "reload", "stop"]).optional() }),
  output: z.looseObject({ ok: z.literal(true), url: z.string().optional() }),
});
export const tabsPinRoute = route({ id: "browser.tabs.pin", input: z.strictObject({ id, on: z.boolean(), force: z.boolean().optional() }), output: ok });
export const openFileRoute = route({ id: "browser.openFile", input: z.strictObject({ root: z.string().min(1), path: z.string().min(1) }), output: opened });
export const evalRoute = route({
  id: "browser.eval",
  input: z.strictObject({ tab: id, expression: z.string().min(1).max(100_000) }),
  output: z.looseObject({ ok: z.boolean(), text: z.string(), type: z.string(), value: z.unknown().optional() }),
});
export const debuggerResumeRoute = route({ id: "browser.debugger.resume", input: z.strictObject({ tab: id }), output: ok });
export const networkDetailRoute = route({ id: "browser.network.detail", input: z.strictObject({ tab: id, id: z.number().int() }), output: z.strictObject({ detail: z.unknown().nullable() }) });
export const networkOpsRoute = route({
  id: "browser.network.ops",
  input: z.strictObject({ tab: id, text: z.string().max(1000).optional() }),
  output: z.strictObject({ ops: z.record(z.string(), z.string()), matches: z.array(z.number()).nullable() }),
});
export const logsClearRoute = route({ id: "browser.logs.clear", input: z.strictObject({ tab: id, kind: logKind }), output: ok });
export const logsPreserveRoute = route({ id: "browser.logs.preserve", input: z.strictObject({ tab: id, kind: logKind, on: z.boolean() }), output: ok });
export const harExportRoute = route({ id: "browser.har.export", input: z.strictObject({ tab: id }), output: z.strictObject({ path: z.string(), count: z.number() }) });
export const rulesGetRoute = route({ id: "browser.rules.get", input: none, output: z.strictObject({ rules: z.array(z.looseObject({ id: z.string() })) }) });
export const rulesSetRoute = route({
  id: "browser.rules.set",
  input: z.strictObject({ rules: z.array(ruleIn).max(MAX_RULES) }),
  output: z.strictObject({ rules: z.array(z.looseObject({ id: z.string() })) }),
});
export const emulationGetRoute = route({ id: "browser.emulation.get", input: z.strictObject({ tab: id }), output: z.strictObject({ emulation: z.looseObject({}).nullable() }) });
export const emulationSetRoute = route({
  id: "browser.emulation.set",
  input: z.strictObject({ tab: id, emulation: emulationShape.nullable() }),
  output: z.strictObject({ emulation: z.looseObject({}).nullable() }),
});
export const statusRoute = route({
  id: "browser.status",
  input: none,
  output: z.looseObject({ state: z.string(), error: z.string().optional(), capabilities: z.looseObject({}).optional() }),
});
export const fileChooserAnswerRoute = route({
  id: "browser.fileChooser.answer",
  input: z.strictObject({ tab: id, id: z.string().min(1).max(40), paths: z.array(z.string().min(1)).max(1000) }),
  output: ok,
});
export const devtoolsTicketRoute = route({ id: "browser.devtools.ticket", input: z.strictObject({ tab: id }), output: z.looseObject({ ticket: z.string(), url: z.string() }) });
export const streamTicketRoute = route({ id: "browser.stream.ticket", input: none, output: z.strictObject({ ticket: z.string() }) });

/** The address a UI route may open: web, `about:blank` or a local file (checked like the tools do). */
async function addressOf(text: string, searchUrl?: string): Promise<string> {
  const url = searchUrl === undefined ? normaliseAddress(text, { allowFile: true }) : resolveAddress(text, { searchUrl });
  if (url.startsWith("file:")) await checkLocalFile(url);
  return url;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const positive = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

/** The tab emulation of a UI request; `cacheDisabled` and `network` keep their current value when the request does not name them. */
export function emulationOf(e: z.infer<typeof emulationShape>, current: Emulation | null): Emulation | null {
  const width = positive(e.width);
  const height = positive(e.height);
  const preset = text(e.preset);
  const input: Emulation = {};
  if (preset) input.preset = preset;
  if (width && height) {
    input.width = width;
    input.height = height;
    const dpr = positive(e.dpr);
    if (dpr) input.dpr = dpr;
    input.mobile = e.mobile === true;
  } else if (preset) {
    if (e.mobile !== undefined) input.mobile = e.mobile;
  }
  const userAgent = text(e.userAgent);
  const locale = text(e.locale);
  const timezone = text(e.timezone);
  if (userAgent) input.userAgent = userAgent;
  if (locale) input.locale = locale;
  if (timezone) input.timezone = timezone;
  const cacheDisabled = "cacheDisabled" in e ? e.cacheDisabled === true : current?.cacheDisabled === true;
  const network = "network" in e ? e.network : current?.network;
  if (cacheDisabled) input.cacheDisabled = true;
  if (network) input.network = network;
  let out: Emulation;
  try {
    out = resolveEmulation(input);
  } catch {
    throw badRequest();
  }
  return Object.keys(out).length ? out : null;
}

function normaliseRules(rules: z.infer<typeof ruleIn>[], existing: readonly InterceptRule[]): InterceptRule[] {
  const old = new Map(existing.map((r) => [r.id, r]));
  const seen = new Set<string>();
  return rules.map((r) => {
    if (seen.has(r.id)) throw badRequest();
    seen.add(r.id);
    const prev = old.get(r.id);
    const delayRaw = "delayMs" in r ? r.delayMs : prev?.delayMs;
    const delayMs = typeof delayRaw === "number" && Number.isFinite(delayRaw) && delayRaw > 0 ? Math.min(Math.round(delayRaw), RULE_DELAY_MAX_MS) : undefined;
    const headersRaw = "headers" in r ? r.headers : prev?.headers;
    const headers = headersRaw
      ? (Object.fromEntries(Object.entries(headersRaw).filter(([k, v]) => k && typeof v === "string")) as Record<string, string>)
      : undefined;
    const hits = prev?.hits ?? (typeof r.hits === "number" ? r.hits : undefined);
    return {
      id: r.id,
      enabled: r.enabled !== false,
      pattern: r.pattern,
      action: r.action,
      ...(r.status ? { status: r.status } : {}),
      ...(r.contentType ? { contentType: r.contentType } : {}),
      ...(typeof r.body === "string" ? { body: r.body } : {}),
      ...(delayMs ? { delayMs } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
      ...(hits !== undefined ? { hits } : {}),
    };
  });
}

const eventsOf = (svc: BrowserService, rec: TabRecord) => {
  const e = svc.events(rec.id);
  if (!e) throw unknownTab();
  return e;
};

export function tabRoutes(deps: RouteDeps): RouteImpl[] {
  const open = (svc: BrowserService, url: string) => svc.openTab(USER, url, { activate: true, openedBy: "user", newTab: true });
  return [
    impl(tabsListRoute, deps, (_i, { svc }) => ({ tabs: svc.tabInfos(), active: svc.active() ?? null })),
    impl(tabsOpenRoute, deps, async (i, { svc }) => {
      const url = await addressOf(i.url ?? "", svc.searchUrl());
      return svc.openTab(USER, url, { activate: i.activate !== false, openedBy: "user", newTab: true });
    }),
    impl(tabsCloseRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.id);
      await svc.close(USER, i.id, i.force === true);
      return { ok: true };
    }),
    impl(tabsCloseManyRoute, deps, async (i, { svc }) => {
      const closed: string[] = [];
      const errors: { id: string; code: string; message: string }[] = [];
      for (const tab of i.ids) {
        try {
          if (tabOf(svc, tab).pinned !== null) {
            errors.push({ id: tab, code: "pinned", message: `Tab ${tab} is pinned.` });
            continue;
          }
          await svc.close(USER, tab, i.force === true);
          closed.push(tab);
        } catch (e) {
          const err = e as { code?: string; message?: string };
          errors.push({ id: tab, code: err.code ?? "error", message: err.message ?? String(e) });
        }
      }
      return { closed, errors };
    }),
    impl(tabsCloseStaleRoute, deps, async (i, { svc }) => ({ closed: await svc.closeStale(i.only ? { only: i.only } : undefined) })),
    impl(tabsActivateRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.id);
      await svc.activate(i.id);
      return { ok: true };
    }),
    impl(tabsNavigateRoute, deps, async (i, { svc }) => {
      if ((i.url === undefined) === (i.action === undefined)) throw badRequest();
      tabOf(svc, i.id);
      if (i.action) {
        if (i.action === "back") await svc.back(i.id);
        else if (i.action === "forward") await svc.forward(i.id);
        else if (i.action === "reload") await svc.reload(i.id);
        else await svc.stopLoading(i.id);
        return { ok: true };
      }
      const url = await addressOf(i.url!, svc.searchUrl());
      const final = await svc.navigate(i.id, url);
      return { ok: true, ...(final ? { url: final } : {}) };
    }),
    impl(tabsPinRoute, deps, (i, { svc }) => {
      tabOf(svc, i.id);
      svc.pin(USER, i.id, i.on, i.force === true);
      return { ok: true };
    }),
    impl(openFileRoute, deps, async (i, { svc }) => {
      const files = deps.files ? deps.files() : getFiles();
      const loc = await files.fs.locate(i.root, i.path, { mustExist: true, readOut: true });
      return open(svc, await addressOf(loc.real));
    }),
    impl(evalRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.tab);
      // A paused page answers no evaluation until it is resumed.
      if (svc.pausedInfo(i.tab).paused) return { ok: false, type: "error", text: "page is paused at a breakpoint; use browser_debugger_eval or browser_debugger_step" };
      const raw = await runtimeEval(svc.session(i.tab), i.expression, { returnByValue: true });
      const r = describeEval(raw);
      return { ok: r.ok, text: r.text, type: evalType(raw), ...(r.value !== undefined ? { value: r.value } : {}) };
    }),
    impl(debuggerResumeRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.tab);
      if (!svc.pausedInfo(i.tab).paused) throw badRequest();
      await svc.session(i.tab).send("Debugger.resume");
      return { ok: true };
    }),
    impl(networkDetailRoute, deps, async (i, { svc }) => {
      const rec = tabOf(svc, i.tab);
      return { detail: (await eventsOf(svc, rec).network.detail(i.id, {})) ?? null };
    }),
    impl(networkOpsRoute, deps, (i, { svc }) => {
      const net = eventsOf(svc, tabOf(svc, i.tab)).network;
      const needle = (i.text ?? "").toLowerCase();
      const ops: Record<string, string> = {};
      const matches: number[] = [];
      for (const e of net.entries()) {
        const rec = net.recorded(e.id);
        const summary = rec?.postData ? summarizeRequest(e.url, rec.postData) : "";
        if (summary) ops[String(e.id)] = summary;
        if (needle && ((rec?.postData?.toLowerCase().includes(needle) ?? false) || (rec?.body?.toLowerCase().includes(needle) ?? false))) matches.push(e.id);
      }
      return { ops, matches: needle ? matches : null };
    }),
    impl(logsClearRoute, deps, (i, { svc }) => {
      eventsOf(svc, tabOf(svc, i.tab))[i.kind].clear();
      return { ok: true };
    }),
    impl(logsPreserveRoute, deps, (i, { svc }) => {
      // One flag per tab, like browser_preserve_logs: both logs whatever `kind` says.
      const events = eventsOf(svc, tabOf(svc, i.tab));
      events.console.preserve = i.on;
      events.network.preserve = i.on;
      return { ok: true };
    }),
    impl(harExportRoute, deps, async (i, { svc }) => exportHar(svc, tabOf(svc, i.tab), deps.now?.())),
    impl(rulesGetRoute, deps, (_i, { svc }) => ({ rules: svc.rules() })),
    impl(rulesSetRoute, deps, async (i, { svc }) => {
      const rules = normaliseRules(i.rules, svc.rules());
      await svc.setRules(rules);
      return { rules };
    }),
    impl(emulationGetRoute, deps, (i, { svc }) => {
      tabOf(svc, i.tab);
      return { emulation: svc.emulation(i.tab) };
    }),
    impl(emulationSetRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.tab);
      const next = i.emulation === null ? null : emulationOf(i.emulation, svc.emulation(i.tab));
      await svc.setEmulation(i.tab, next);
      return { emulation: next };
    }),
    impl(statusRoute, deps, (_i, { svc }) => svc.status(), { start: false }),
    impl(fileChooserAnswerRoute, deps, async (i, { svc }) => {
      tabOf(svc, i.tab);
      const chooser = svc.takeChooser(i.id);
      if (!chooser || chooser.tab !== i.tab) throw new AppError("invalid", "unknownChooser", "Unknown file chooser");
      if (i.paths.length) await svc.session(i.tab).send("DOM.setFileInputFiles", { files: i.paths, backendNodeId: chooser.backendNodeId });
      return { ok: true };
    }),
    impl(devtoolsTicketRoute, deps, (i, { svc }) => {
      tabOf(svc, i.tab);
      return deps.sockets().devtoolsTicket(i.tab);
    }),
    impl(streamTicketRoute, deps, () => deps.sockets().streamTicket()),
  ];
}
