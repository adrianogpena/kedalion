// browser_network, browser_network_detail, browser_network_mark, browser_preserve_logs, browser_export_har. Spec: browser.md L124-132.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NetworkDetail, NetworkEntry } from "@kedalion/cdp";
import { select, tool } from "@kedalion/contract";
import type { AnyTool } from "@kedalion/core";
import type { ToolCtx } from "@kedalion/mcp/context";
import { z } from "zod";
import { STATIC_TYPES, compactUrl, decodeOperations, summarizeRequest } from "../../decoders";
import { browserError } from "../../ext/g1";
import { writeHar } from "../../ext/g3";
import { frameLabel } from "../../ext/g7";
import type { BrowserService, PageToolDeps, TabRecord } from "../../types";
import { BODY_SLICE, BODY_SLICE_MAX, BODY_SLICE_MIN, REQUEST_BODY_SLICE, headerLines, prettyBody, sliceBody, stamp } from "./body";
import { createInterceptTool } from "./intercept";
import { callerOf, clampInt, eventsOf, tabArg, tabOf } from "./util";

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 500;

/** `iframe <long url>` as `iframe <short label>`. */
const frameText = (frame: string): string => (frame.startsWith("iframe ") ? `iframe ${frameLabel(frame.slice(7))}` : frame);

/** One network line (also used by the UI route of g16). `ops` is the rpc summary of the request body; `now` the clock for pending requests. */
export function networkLine(e: NetworkEntry, opts: { compact?: boolean; now?: number; ops?: string } = {}): string {
  const now = opts.now ?? Date.now();
  const head = [`#${e.id}`, e.method, String(e.status ?? (e.failed ? "FAILED" : "...")), ...(e.type ? [e.type] : []), opts.compact ? compactUrl(e.url) : e.url].join(" ");
  const tail = [
    e.failed ? `  (${e.failed})` : "",
    e.fromCache ? "  (cache)" : "",
    e.frame ? `  {${frameText(e.frame)}}` : "",
    e.timing !== undefined ? `  ${Math.round(e.timing)}ms` : "",
    !e.done && e.startedAt !== undefined ? `  pending ${Math.round((now - e.startedAt) / 1000)}s` : "",
    opts.ops ? `  / ${opts.ops}` : "",
  ];
  return head + tail.join("");
}

const marks = new Map<string, number>();
const markKey = (caller: string | null, tab: string, name: string): string => `${caller ?? "anonymous"}|${tab}|${name}`;

/** Drops the network marks of a launch (called when the launch ends). */
export function dropNetworkMarks(launchId: string): void {
  const prefix = `${launchId}|`;
  for (const k of [...marks.keys()]) if (k.startsWith(prefix)) marks.delete(k);
}

/** HAR of the tab's log into the Downloads folder (also used by the UI route of g16). */
export async function exportHar(svc: BrowserService, rec: TabRecord, now: number = Date.now()): Promise<{ path: string; count: number }> {
  const network = eventsOf(svc, rec).network;
  const entries = network.entries();
  const details = new Map<number, NetworkDetail>();
  for (const e of entries) {
    const d = await network.detail(e.id, {});
    if (d) details.set(e.id, d);
  }
  let host = "";
  try {
    host = new URL(rec.url).hostname;
  } catch {
    host = "";
  }
  return writeHar({ entries, details, host, dir: svc.downloadsDir(), now: new Date(now) });
}

export function createNetworkTools(deps: PageToolDeps): AnyTool[] {
  const network = tool<ToolCtx, any>({
    name: "browser_network",
    title: "Browser network",
    description: "Network requests of the tab, oldest first. Each line starts with its id (for browser_network_detail).",
    input: z.object({
      url: z.string().optional().describe("Only URLs containing this text."),
      status: z.number().optional(),
      type: z.string().optional().describe("Resource type, e.g. XHR, Fetch, Document, Script."),
      failedOnly: z.boolean().optional().describe("Failed or canceled requests and HTTP 4xx/5xx."),
      compact: z.boolean().optional().describe("Hide successful static requests (images, styles, scripts, fonts, media) and OPTIONS; show URLs as path plus short query values."),
      limit: z.number().optional().describe("Default 50, max 500."),
      offset: z.number().optional().describe("Skip this many matches, default 0."),
      body: z.string().optional().describe("Only requests whose decoded request body or recorded response body contains this text (case-insensitive)."),
      sinceMark: z.string().optional().describe("Only requests after the named browser_network_mark."),
      pendingOver: z.number().optional().describe("Only requests still pending after more than this many ms; shows their age."),
      method: z.string().optional().describe("Only this HTTP method, e.g. POST or OPTIONS (preflights)."),
      frame: z.string().optional().describe("Only requests made by this cross-origin iframe: its number (see browser_tabs frames=true) or part of its URL."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const log = eventsOf(svc, rec).network;
      let since: number | undefined;
      if (a.sinceMark) {
        since = marks.get(markKey(callerOf(ctx), rec.id, a.sinceMark));
        if (since === undefined) throw browserError("not_found", `No network mark named ${a.sinceMark}. Create it with browser_network_mark.`);
      }
      let frameNeedle: string | undefined;
      if (a.frame) {
        const frames = svc.frames(rec.id);
        frameNeedle = (/^\d+$/.test(a.frame) ? frames[Number(a.frame) - 1]?.url : undefined) ?? a.frame;
      }
      const status = typeof a.status === "number" && Number.isFinite(a.status) ? clampInt(a.status, 100, 599, 200) : undefined;
      const now = deps.now();
      let all = log.entries({
        ...(since !== undefined ? { since } : {}),
        filter: { ...(a.url ? { text: a.url } : {}), ...(a.type ? { type: a.type } : {}), ...(status !== undefined ? { status } : {}), ...(a.failedOnly ? { failed: true } : {}) },
      });
      if (a.pendingOver !== undefined && Number.isFinite(a.pendingOver)) {
        const over = Math.max(a.pendingOver, 0);
        all = all.filter((e) => !e.done && now - (e.startedAt ?? now) > over);
      }
      if (a.method) all = all.filter((e) => e.method.toUpperCase() === a.method!.toUpperCase());
      if (frameNeedle) all = all.filter((e) => e.frame?.toLowerCase().includes(frameNeedle!.toLowerCase()));
      const bodyText = a.body?.toLowerCase();
      if (bodyText) {
        all = all.filter((e) => {
          const r = log.recorded(e.id);
          if (!r) return false;
          const req = r.postData ? `${r.postData}\n${prettyBody(r.postData, "application/x-www-form-urlencoded")}` : "";
          return req.toLowerCase().includes(bodyText) || (r.body?.toLowerCase().includes(bodyText) ?? false);
        });
      }
      let hidden = 0;
      if (a.compact) {
        const before = all.length;
        all = all.filter((e) => e.failed || (e.status ?? 0) >= 400 || (e.method !== "OPTIONS" && (!e.type || !STATIC_TYPES.includes(e.type.toLowerCase()))));
        hidden = before - all.length;
      }
      const note = hidden ? `\n(${hidden} static or preflight requests hidden by compact)` : "";
      if (!all.length) return `No matching requests.${note}`;
      const offset = clampInt(a.offset, 0, Number.MAX_SAFE_INTEGER, 0);
      const limit = clampInt(a.limit, 1, LIMIT_MAX, LIMIT_DEFAULT);
      const page = all.slice(offset, offset + limit);
      if (!page.length) return `No matching requests at offset ${offset} (${all.length} matching).${note}`;
      const lines = page.map((e) => networkLine(e, { compact: !!a.compact, now, ops: summarizeRequest(e.url, log.recorded(e.id)?.postData) }));
      const next = offset + page.length;
      const more = next < all.length ? `\n... ${all.length - next} more (${all.length} matching); pass offset=${next}` : "";
      return { text: `${lines.join("\n")}${more}${note}`, hint: `Pass a smaller limit or offset=${next}.` };
    },
  });

  const detail = tool<ToolCtx, any>({
    name: "browser_network_detail",
    title: "Browser network detail",
    description:
      "Headers, request body and response body of one request from browser_network. Credential headers (authorization, cookie, set-cookie) show only their length; browser boilerplate headers (sec-*, user-agent, ...) are counted, not listed, unless allHeaders=true. select returns only a JSON path of the response body. saveBody writes the whole response body to a file.",
    input: z.object({
      id: z.number().describe("Request id from browser_network."),
      headers: z.boolean().optional().describe("Default true; false leaves out the request and response headers."),
      allHeaders: z.boolean().optional().describe("Also list the browser boilerplate headers (sec-*, user-agent, accept-*, ...)."),
      select: z.string().optional().describe("Response body: JSON path to return instead of the body, e.g. $.items[0].id (body must be JSON)."),
      decoded: z.boolean().optional().describe("Default true: url-decoded, indented request body and the list of RPC operations."),
      bodyOffset: z.number().optional().describe("Response body: first character to show, default 0."),
      bodyLimit: z.number().optional().describe(`Response body: characters to show, default ${BODY_SLICE}, ${BODY_SLICE_MIN}..${BODY_SLICE_MAX}.`),
      grep: z.string().optional().describe("Response body: only the lines containing this text (case-insensitive), with 2 lines of context."),
      saveBody: z.boolean().optional().describe("Write the whole decoded response body to a file under <home>/traces/bodies and return its path."),
      tab: tabArg,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const log = eventsOf(svc, rec).network;
      const id = Math.trunc(a.id);
      const entry = log.entries().find((e) => e.id === id);
      const d = entry ? await log.detail(id, { full: !!a.saveBody }) : undefined;
      if (!entry || !d) throw browserError("not_found", `No request with id ${id}`);
      if (a.saveBody) {
        if (d.body === undefined) throw browserError("not_found", `Request ${id} has no response body to save.`);
        const data = d.base64 ? Buffer.from(d.body, "base64") : Buffer.from(d.body, "utf8");
        const dir = join(svc.home(), "traces", "bodies");
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${stamp(new Date(deps.now()))}-${rec.id}-${id}`);
        await writeFile(file, data, { mode: 0o600 });
        return `Saved response body of #${id} (${d.mime ?? "unknown type"}, ${data.length} bytes) to ${file}`;
      }
      const all = !!a.allHeaders;
      const parts: string[] = [];
      if (a.headers !== false) parts.push(`Request headers:\n${headerLines(d.requestHeaders, all)}`, `Response headers:\n${headerLines(d.responseHeaders, all)}`);
      if (d.postData) {
        if (a.decoded === false) parts.push(`Request body:\n${d.postData}`);
        else {
          const contentType = d.requestHeaders["Content-Type"] ?? d.requestHeaders["content-type"] ?? "";
          const ops = decodeOperations(entry.url, d.postData);
          const needle = a.grep?.toLowerCase();
          const shown = needle ? ops.filter((o) => o.toLowerCase().includes(needle)) : ops;
          if (ops.length) {
            parts.push(`Operations (${needle ? `${shown.length} of ${ops.length} match "${a.grep}"` : ops.length}):\n${shown.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
          }
          parts.push(sliceBody("Request body (decoded)", prettyBody(d.postData, contentType), "", 0, REQUEST_BODY_SLICE, a.grep));
        }
      }
      if (d.body !== undefined) {
        if (d.base64) {
          parts.push(`Response body: binary ${d.mime ?? "unknown type"}, ${d.bodyBytes ?? Math.floor((d.body.length * 3) / 4)} bytes${d.truncated ? " (cut)" : ""}; not shown, pass saveBody=true to write it to a file`);
        } else {
          let body = d.body;
          let note = d.truncated ? " (truncated by the app)" : "";
          if (a.select) {
            try {
              const picked = select(JSON.parse(body), a.select);
              body = picked === undefined ? `(no value at ${a.select})` : typeof picked === "string" ? picked : JSON.stringify(picked, null, 2);
              note += ` at ${a.select}`;
            } catch {
              parts.push("(body is not valid JSON; select ignored)");
            }
          }
          parts.push(sliceBody("Response body", body, note, clampInt(a.bodyOffset, 0, Number.MAX_SAFE_INTEGER, 0), clampInt(a.bodyLimit, BODY_SLICE_MIN, BODY_SLICE_MAX, BODY_SLICE), a.grep));
        }
      }
      if (d.blockedCookies?.length) parts.push(`Blocked cookies:\n${d.blockedCookies.join("\n")}`);
      if (d.frames) {
        const f = d.frames;
        parts.push(`Frames (${f.length}, newest last; payload cut at 4 KB):\n${f.map((x, i) => `${i + 1}. ${x.dir === "sent" ? ">>" : "<<"} ${x.opcode} ${x.payload.length > 300 ? `${x.payload.slice(0, 300)}...` : x.payload}`).join("\n")}`);
      }
      return { text: parts.join("\n\n"), hint: "Output is cut; use bodyOffset/bodyLimit or grep to read the response body in parts." };
    },
  });

  const mark = tool<ToolCtx, any>({
    name: "browser_network_mark",
    title: "Browser network mark",
    description: "Remember the current end of the network log under a name; browser_network sinceMark=<name> then lists only later requests.",
    input: z.object({ name: z.string().min(1), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const id = eventsOf(svc, rec).network.entries({ limit: 1 }).at(-1)?.id ?? 0;
      marks.set(markKey(callerOf(ctx), rec.id, a.name), id);
      return `Mark ${a.name} set after request #${id}.`;
    },
  });

  const preserve = tool<ToolCtx, any>({
    name: "browser_preserve_logs",
    title: "Browser preserve logs",
    description: "Keep (on) or drop (off) the console and network logs of the tab when the page navigates. Off is the default.",
    input: z.object({ on: z.boolean(), tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "act");
      const events = eventsOf(svc, rec);
      events.console.preserve = a.on;
      events.network.preserve = a.on;
      return `Logs are ${a.on ? "kept" : "cleared"} on navigation.`;
    },
  });

  const har = tool<ToolCtx, any>({
    name: "browser_export_har",
    title: "Browser export har",
    description: "Save the network log of the tab as a HAR file in the Downloads folder; returns the path. The HAR contains cookies and Authorization headers in plain text (not redacted).",
    input: z.object({ tab: tabArg }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { svc, rec } = await tabOf(ctx, a.tab, "read");
      const r = await exportHar(svc, rec, deps.now());
      return `Saved ${r.count} requests to ${r.path}`;
    },
  });

  return [network, detail, mark, preserve, har, createInterceptTool()] as AnyTool[];
}
