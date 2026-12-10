import type { ToolCtx } from "@kedalion/mcp/context";
import type { AnyTool } from "@kedalion/core";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { callKd, challengeNote } from "../../ext/g6";
import { describeEval, frameLabel, runtimeEval } from "../../ext/g7";
import type { BrowserService, Caller, PageToolDeps, TabRecord } from "../../types";
import { checkLocalFile, normaliseAddress } from "../common/address";
import { callerOf, clampInt, readyService, resolveTab, sleep } from "../common/session";
import { ptool } from "../common/tool";

const TAB = z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab.");

/** Titles an app shows while it boots (SmartGWT "Contacting Miles...", "Loading..."). */
export const BOOT_TITLE = /^(contacting|loading|please wait|starting|initiali[sz]ing|connecting)\b|\.\.\.$|…$/i;

/** `<n>s` under a minute, `<n>m` under an hour, `<n>h` under a day, else `<n>d`. */
export function ageText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export interface LaunchInfo {
  titleOf(launchId: string): string | undefined;
  isLaunchLive(launchId: string): boolean;
}

const isSession = (owner: string): boolean => owner !== "user" && owner !== "anonymous";

/** `<title>` of a live session, `user`, `anonymous`, `ended: <title>`. */
export function ownerLabel(rec: TabRecord, info: LaunchInfo): string {
  if (!isSession(rec.owner)) return rec.owner;
  const title = info.titleOf(rec.owner) ?? rec.owner;
  return info.isLaunchLive(rec.owner) ? title : `ended: ${title}`;
}

const isBlank = (t: TabRecord): boolean => t.url === "" || t.url === "about:blank";

/** Why each tab looks stale (`blank`, `duplicate of <id>`, `ended session`, boot title); the active tab is judged first. */
export function staleReasons(tabs: TabRecord[], active: string | undefined, info: LaunchInfo): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, string>();
  const first = active !== undefined ? tabs.find((t) => t.id === active) : undefined;
  const ordered = first ? [first, ...tabs.filter((t) => t !== first)] : tabs;
  for (const t of ordered) {
    if (isSession(t.owner) && !info.isLaunchLive(t.owner)) {
      out.set(t.id, "ended session");
      continue;
    }
    if (isBlank(t)) {
      out.set(t.id, "blank");
      continue;
    }
    if (BOOT_TITLE.test(t.title.trim())) {
      out.set(t.id, `title still "${t.title.trim()}", page may be stuck loading the app`);
      continue;
    }
    const firstId = seen.get(t.url);
    if (firstId !== undefined) {
      out.set(t.id, `duplicate of ${firstId}`);
      continue;
    }
    seen.set(t.url, t.id);
  }
  return out;
}

const closable = (reason: string): boolean => reason === "blank" || reason === "ended session" || reason.startsWith("duplicate of ");

export function tabLine(t: TabRecord, active: boolean, stale: string, info: LaunchInfo, now: number): string {
  return `${active ? "*" : " "} ${t.id}${t.pinned !== null ? " [pinned]" : ""}  ${t.title || "(untitled)"}  ${t.url}${t.loading ? "  (loading)" : ""}${stale ? `  [stale: ${stale}]` : ""}  (${ownerLabel(t, info)}, ${t.openedBy}, opened ${ageText(now - t.openedAt)}, used ${ageText(now - t.lastUsedAt)})`;
}

const lastNetworkId = (service: BrowserService, tab: string): number => service.events(tab)?.network.entries({ limit: 1 }).at(-1)?.id ?? 0;

/** Waits (up to `ms`) for the main-document request after `since`; returns its failure text, if it failed (`canceled` ignored). */
export async function navFailure(service: BrowserService, tab: string, since: number, ms = 2000): Promise<string | undefined> {
  const network = service.events(tab)?.network;
  if (!network) return undefined;
  const deadline = Date.now() + ms;
  for (;;) {
    const main = network.entries({ since, filter: { type: "document" } }).at(-1);
    if (main?.failed && main.failed !== "canceled") return main.failed;
    if (main?.done) return undefined;
    if (Date.now() >= deadline) return undefined;
    await sleep(100);
  }
}

/**
 * Waits for the load, then reports URL, title, status of the main document, boot-title and bot-check notes.
 * `since` = last network id before the navigation.
 */
export async function loadReport(service: BrowserService, tab: string, since: number, opts: { timeoutMs?: number; waitFrame?: string } = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  await sleep(200);
  let done = false;
  while (Date.now() < deadline) {
    const info = service.list().find((t) => t.id === tab);
    if (!info) return `Tab ${tab} is closed.`;
    if (!info.loading) {
      const r = await runtimeEval(service.session(tab), "document.readyState", { returnByValue: true, awaitPromise: false, timeoutMs: 3000 }).catch(() => undefined);
      const d = r === undefined ? undefined : describeEval(r);
      if (d?.ok && d.value !== "loading") {
        done = true;
        break;
      }
    }
    await sleep(150);
  }
  const rec = service.list().find((t) => t.id === tab);
  if (!rec) return `Tab ${tab} is closed.`;
  const v = await callKd<{ title: string; url: string; challenge: string | null }>(service.session(tab), "({ title: document.title, url: location.href, challenge: kd.challenge() })", { timeoutMs: 5000 }).catch(() => undefined);
  const url = v?.url ?? rec.url;
  const title = v?.title ?? rec.title;
  const main = service.events(tab)?.network.entries({ since, filter: { type: "document" } }).at(-1);
  const lines = [`URL: ${url || "?"}`, `Title: ${title || "(none)"}`];
  if (url.startsWith("file:")) lines.push("Status: (file)");
  else if (main?.status) lines.push(`Status: ${main.status}`);
  if (!done) lines.push(`Still loading after ${Math.round(timeoutMs / 1000)}s.`);
  else if (title && BOOT_TITLE.test(title.trim())) {
    lines.push(`Page still loading the app: the title is "${title.trim()}"; browser_wait_for text or eval until the app is ready, or reload if it never changes.`);
  }
  if (opts.waitFrame) {
    const needle = opts.waitFrame.toLowerCase();
    const find = () => service.frames(tab).findIndex((f) => f.url.toLowerCase().includes(needle));
    const frameDeadline = Date.now() + Math.max(deadline - Date.now(), 5000);
    while (find() < 0 && Date.now() < frameDeadline) await sleep(200);
    const i = find();
    lines.push(i >= 0 ? `Iframe ${i + 1} ready: ${frameLabel(service.frames(tab)[i]!.url)}` : `No iframe matching "${opts.waitFrame}" appeared.`);
  }
  if (v?.challenge) {
    lines.push(challengeNote(v.challenge));
    service.notifyWaiting(tab, "bot");
  }
  return lines.join("\n");
}

const originOf = (url: string): string | undefined => {
  if (!/^https?:/i.test(url)) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

function withHint(deps: PageToolDeps, caller: Caller, service: BrowserService, tab: string, text: string): string {
  const url = service.list().find((t) => t.id === tab)?.url ?? "";
  const origin = originOf(url);
  const hint = origin ? deps.knowledgeHint(caller, origin) : "";
  return hint ? `${text}\n\n${hint}` : text;
}

interface OpenArgs {
  url: string;
  tab?: string | undefined;
  newTab?: boolean | undefined;
  wait?: boolean | undefined;
  timeoutMs?: number | undefined;
  waitFrame?: string | undefined;
}

/** browser_open and browser_navigate goto. */
async function openAddress(ctx: ToolCtx, deps: PageToolDeps, a: OpenArgs): Promise<string> {
  const service = await readyService();
  const caller = callerOf(ctx);
  const url = normaliseAddress(a.url, { allowFile: true });
  if (url.startsWith("file:")) await checkLocalFile(url);
  const timeoutMs = clampInt(a.timeoutMs, 1000, 60_000, 15_000);
  const wait = a.wait !== false;
  const key = caller ?? "anonymous";
  const wantNew = a.newTab === true || (caller === null && !a.tab);

  let id: string;
  let since: number;
  let navErr: string | undefined;
  let head: string;
  if (a.tab !== undefined && a.tab !== "" && !wantNew) {
    const rec = await resolveTab(ctx, a.tab, "act");
    id = rec.id;
    since = lastNetworkId(service, id);
    navErr = (await service.navigate(id, url)) ?? (await navFailure(service, id, since));
    head = wait ? `Loaded in tab ${id}` : `Opened ${url} in tab ${id}`;
  } else {
    const before = service.list();
    const ownFree = before.filter((t) => t.owner === key && t.pinned === null).length;
    const lastIds = new Map(before.map((t) => [t.id, lastNetworkId(service, t.id)] as const));
    const { tab, reused } = await service.openTab(caller, url, { newTab: wantNew });
    id = tab.id;
    since = lastIds.get(id) ?? 0;
    navErr = await navFailure(service, id, since);
    const sameTab = reused && !wantNew && ownFree > 0;
    if (wait) head = sameTab ? `Loaded in tab ${id}` : `Opened in tab ${id}${reused ? ` (tab limit reached: reused ${id})` : ""}`;
    else head = `Opened ${url} in tab ${id}${reused && !sameTab ? ` (tab limit reached: reused ${id})` : ""}`;
  }
  if (navErr) throw browserError("nav_failed", `Navigation failed: ${navErr} (tab ${id}, ${url})`);
  if (!wait) return withHint(deps, caller, service, id, head);
  const report = await loadReport(service, id, since, { timeoutMs, ...(a.waitFrame ? { waitFrame: a.waitFrame } : {}) });
  return withHint(deps, caller, service, id, `${head}\n${report}`);
}

export function createTabTools(deps: PageToolDeps): AnyTool[] {
  const info: LaunchInfo = { titleOf: deps.titleOf, isLaunchLive: deps.isLaunchLive };

  const tabs = ptool({
    name: "browser_tabs",
    title: "List browser tabs",
    description:
      "List the open tabs of the Browser view (the active one is marked with *; each line ends with the owner, who opened it and its age). Starts the browser when it is not running. frames=true also lists the cross-origin iframes (numbered, with a short label; pass the number or a URL part as `frame` to browser_snapshot, browser_extract, browser_eval, browser_wait_for or browser_network to read inside one). tab limits the list to one tab. pin=<id> marks a tab as in use for a test (it is never reused or navigated by the tab limit); unpin=<id> frees it; force=true lets pin/unpin act on another owner's tab. closeStale=true closes blank tabs, duplicates of another tab's URL and tabs of ended sessions; never the active, a pinned or another live session's tab. Tabs stuck on a boot title (\"Contacting Miles...\") are only flagged.",
    input: z.object({
      tab: z.string().optional().describe("Only this tab id."),
      frames: z.boolean().optional().describe("List the cross-origin iframes of each tab."),
      pin: z.string().optional().describe("Tab id to pin."),
      unpin: z.string().optional().describe("Tab id to unpin."),
      force: z.boolean().optional().describe("Let pin/unpin act on a tab of another owner."),
      closeStale: z.boolean().optional().describe("Close blank, duplicate and ended-session tabs."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const service = await readyService();
      const caller = callerOf(ctx);
      const force = a.force === true;
      if (a.pin) service.pin(caller, a.pin, true, force);
      if (a.unpin) service.pin(caller, a.unpin, false, force);
      const closed: string[] = [];
      if (a.closeStale) {
        const all = service.list();
        const active = service.active();
        const reasons = staleReasons(all, active, info);
        for (const t of all) {
          const why = reasons.get(t.id);
          if (!why || !closable(why) || t.id === active || t.pinned !== null) continue;
          if (isSession(t.owner) && t.owner !== caller && info.isLaunchLive(t.owner)) continue;
          try {
            await service.close(caller, t.id, true);
            closed.push(`${t.id} (${why})`);
          } catch {
            // closed meanwhile
          }
        }
      }
      const gone = new Set(closed.map((c) => c.split(" ")[0]));
      const all = service.list().filter((t) => !gone.has(t.id));
      const active = service.active();
      const reasons = staleReasons(all, active, info);
      const shown = all.filter((t) => !a.tab || t.id === a.tab);
      const now = deps.now();
      const lines = shown.flatMap((t) => [
        tabLine(t, t.id === active, reasons.get(t.id) ?? "", info, now),
        ...(a.frames ? service.frames(t.id).map((f, i) => `    frame ${i + 1}: ${frameLabel(f.url)}`) : []),
      ]);
      const head = closed.length ? [`Closed ${closed.length} stale tab${closed.length === 1 ? "" : "s"}: ${closed.join(", ")}`] : [];
      return [...head, ...(lines.length ? lines : ["No tabs are open."])].join("\n");
    },
  });

  const close = ptool({
    name: "browser_close",
    title: "Close browser tabs",
    description:
      "Close tabs. No arguments: your own most recent tab. tab=<id> closes that tab; all=true closes every tab you own (calls without a session id must pass tab). A tab of the user or of another live session, or a pinned tab, needs force=true; pass it only when the user asked. Closing the last tab leaves none open.",
    input: z.object({
      tab: TAB,
      all: z.boolean().optional().describe("Close every tab you own."),
      force: z.boolean().optional().describe("Close a pinned tab or a tab of another owner; only when the user asked."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const service = await readyService();
      const caller = callerOf(ctx);
      const key = caller ?? "anonymous";
      const force = a.force === true;
      if (a.tab && a.all) throw browserError("invalid_args", "pass tab or all, not both");
      const closed: string[] = [];
      if (a.all) {
        if (caller === null) throw browserError("invalid_args", "pass tab=<id> (calls without a session id must name the tab)");
        const skipped: string[] = [];
        for (const t of service.list().filter((x) => x.owner === key)) {
          if (t.pinned !== null && !force) {
            skipped.push(t.id);
            continue;
          }
          await service.close(caller, t.id, force);
          closed.push(t.id);
        }
        if (!closed.length) return skipped.length ? `No tabs to close. Pinned and left open: ${skipped.join(", ")} (unpin with browser_tabs unpin=<id>).` : "No tabs to close.";
        return `Closed ${closed.length} tab${closed.length === 1 ? "" : "s"}: ${closed.join(", ")}${skipped.length ? `\nPinned and left open: ${skipped.join(", ")}` : ""}`;
      }
      const rec = await resolveTab(ctx, a.tab, "act", { skipGuard: true });
      if (rec.pinned !== null && !force && rec.owner === key) {
        throw browserError("invalid_args", `tab ${rec.id} is pinned; unpin it first with browser_tabs unpin=${rec.id}`);
      }
      await service.close(caller, rec.id, force);
      return `Closed 1 tab: ${rec.id}`;
    },
  });

  const open = ptool({
    name: "browser_open",
    title: "Open a URL",
    description:
      "Open a URL: in a new tab (newTab), in the tab given, or in your own most recent tab (a new tab when you have none). Accepts http, https, about:blank and local file addresses (file:///C:/dir/a.html or a Windows path to an html, svg, txt, json, xml or image file). Waits until the page has loaded (wait=false to return at once) and returns the final URL, title, HTTP status and a warning when a bot check (Cloudflare, hCaptcha) covers the page.",
    input: z.object({
      tab: TAB,
      url: z.string().describe("Address; a bare host gets https:// (http:// for localhost)."),
      newTab: z.boolean().optional().describe("Open in a new tab."),
      wait: z.boolean().optional().describe("Wait for the load and report the result, default true."),
      timeoutMs: z.number().optional().describe("Longest wait for the load, default 15000, 1000 to 60000."),
      waitFrame: z.string().optional().describe("After the load, also wait until a cross-origin iframe whose URL contains this text exists (embedded apps load late); reports its number."),
    }),
    annotations: { readOnlyHint: false },
    handler: (ctx, a) => openAddress(ctx, deps, a),
  });

  const navigate = ptool({
    name: "browser_navigate",
    title: "Navigate a tab",
    description: "Go back, go forward, reload or stop loading; goto loads `url` in the tab (like browser_open without newTab).",
    input: z.object({
      tab: TAB,
      action: z.enum(["back", "forward", "reload", "stop", "goto"]),
      url: z.string().optional().describe("Address for goto."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (a.action === "goto") {
        if (!a.url) throw browserError("invalid_args", "goto needs url");
        return openAddress(ctx, deps, { url: a.url, tab: a.tab });
      }
      const rec = await resolveTab(ctx, a.tab, "act");
      const service = await readyService();
      const since = lastNetworkId(service, rec.id);
      if (a.action === "back") await service.back(rec.id);
      else if (a.action === "forward") await service.forward(rec.id);
      else if (a.action === "reload") await service.reload(rec.id);
      else await service.stopLoading(rec.id);
      if (a.action === "stop") return `stop done on tab ${rec.id}`;
      const failed = await navFailure(service, rec.id, since);
      if (failed) throw browserError("nav_failed", `Navigation failed: ${failed} (tab ${rec.id}, ${rec.url})`);
      return `${a.action} done on tab ${rec.id}\n${await loadReport(service, rec.id, since)}`;
    },
  });

  return [tabs, close, open, navigate];
}
