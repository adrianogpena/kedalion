import type { NetworkEntry } from "@kedalion/cdp";
import { type AnyTool, createRedactor } from "@kedalion/core";
import { summarizeRequest } from "../decoders";
import { getBrowserService } from "../holder";
import type { TabEvents } from "../types";
import { SUMMARY_CAP, type StepLog, oneLine } from "./log";

const VALUE_TOOLS = new Set([
  "browser_cookies",
  "browser_cookie_set",
  "browser_cookies_clear",
  "browser_storage",
  "browser_storage_set",
  "browser_storage_clear",
  "browser_eval",
  "browser_debugger_eval",
  "browser_select",
  "browser_intercept",
  "browser_type",
  "browser_fill",
]);

const redactor = createRedactor();
const chars = (s: string) => `[${s.length} chars]`;

/** The arguments without `tab`, one line cut at 120 characters; values of the tools that handle secrets are `[N chars]`. */
export function summarizeArgs(tool: string, args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const { tab: _tab, ...rest } = args as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    const hide = typeof v === "string" && (VALUE_TOOLS.has(tool) || (tool === "browser_wait_for" && k === "eval"));
    out[k] = hide ? chars(v as string) : v;
  }
  if (!Object.keys(out).length) return "";
  return oneLine(redactor.redact(JSON.stringify(out)), SUMMARY_CAP);
}

/** Plain text of a handler result, as the registry would send it. */
export function resultText(value: unknown): { text: string; ok: boolean } {
  if (typeof value === "string") return { text: value, ok: true };
  if (value && typeof value === "object") {
    const o = value as { text?: unknown; content?: unknown };
    if (value.constructor?.name === "ToolErrorResult" && typeof o.text === "string") return { text: o.text, ok: false };
    if (Array.isArray(o.content)) {
      const parts = (o.content as { type?: string; text?: string }[]).map((c) => (c.type === "text" ? String(c.text ?? "") : `[${c.type ?? "content"}]`));
      return { text: parts.join(" "), ok: true };
    }
    if (typeof o.text === "string") return { text: o.text, ok: true };
  }
  return { text: value === undefined ? "" : JSON.stringify(value), ok: true };
}

export function describeRequest(e: NetworkEntry, postData?: string): string {
  let path = e.url;
  try {
    const u = new URL(e.url);
    path = u.pathname + u.search;
  } catch {
    // keep the raw url
  }
  const ops = summarizeRequest(e.url, postData);
  return `${e.method} ${e.status ?? (e.failed ? "FAILED" : "...")} ${path}${ops ? `  [${ops}]` : ""}`;
}

interface Mark {
  id: string;
  events: TabEvents;
  net: number;
  cons: number;
}

const maxId = (xs: { id: number }[]): number => xs.reduce((m, x) => Math.max(m, x.id), 0);

function watchedTabs(caller: string | null, tab: unknown): string[] {
  try {
    const service = getBrowserService();
    if (typeof tab === "string" && tab) return [tab];
    const label = caller ?? "anonymous";
    const active = service.active();
    return service.list().filter((t) => t.owner === label || t.id === active).map((t) => t.id);
  } catch {
    return [];
  }
}

function markTabs(ids: string[]): Mark[] {
  const marks: Mark[] = [];
  let service;
  try {
    service = getBrowserService();
  } catch {
    return marks;
  }
  for (const id of ids) {
    try {
      const events = service.events(id);
      if (events) marks.push({ id, events, net: maxId(events.network.entries()), cons: maxId(events.console.entries()) });
    } catch {
      // a closed tab has no events
    }
  }
  return marks;
}

function collect(marks: Mark[]): { requests: string[]; consoleErrors: number } {
  const requests: string[] = [];
  let consoleErrors = 0;
  for (const m of marks) {
    try {
      for (const e of m.events.network.entries()) {
        if (e.id > m.net) requests.push(describeRequest(e, m.events.network.recorded(e.id)?.postData));
      }
      consoleErrors += m.events.console.entries().filter((e) => e.id > m.cons && e.level === "error").length;
    } catch {
      // ignore a tab that went away
    }
  }
  return { requests, consoleErrors };
}

/** Same name, input, annotations and quitGuard; the handler records each call of a named caller (anonymous calls are not recorded). */
export function wrapWithSteps(tools: AnyTool[], log: StepLog, now: () => number): AnyTool[] {
  return tools.map((t): AnyTool => ({
    ...t,
    async handler(ctx, args) {
      const caller: string | null = ctx.caller?.launchId ?? null;
      if (caller === null) return t.handler(ctx, args);
      const started = now();
      const marks = markTabs(watchedTabs(caller, (args as { tab?: unknown } | undefined)?.tab));
      const finish = (text: string, ok: boolean) => {
        try {
          const { requests, consoleErrors } = collect(marks);
          const shown = VALUE_TOOLS.has(t.name) ? chars(text) : oneLine(redactor.redact(text), SUMMARY_CAP);
          log.record({
            toolCallId: String(ctx.callId),
            caller,
            tool: t.name,
            args: summarizeArgs(t.name, args),
            result: JSON.stringify({ ok, ms: Math.max(0, now() - started), text: shown, requests: requests.map((r) => redactor.redact(r)), consoleErrors }),
            at: started,
          });
        } catch (e) {
          ctx.log?.warn?.(`browser step not recorded: ${e instanceof Error ? e.message : String(e)}`);
        }
      };
      try {
        const value = await t.handler(ctx, args);
        const r = resultText(value);
        finish(r.text, r.ok);
        return value;
      } catch (e) {
        finish(e instanceof Error ? e.message : String(e), false);
        throw e;
      }
    },
  }));
}
