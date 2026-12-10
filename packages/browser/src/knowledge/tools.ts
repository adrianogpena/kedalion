import type { ToolCtx } from "@kedalion/mcp/context";
import type { AnyTool } from "@kedalion/core";
import { z } from "zod";
import { type BrowserStores, browserError } from "../ext/g1";
import { getBrowserService } from "../holder";
import { ptool } from "../tools/common/tool";
import type { BrowserConfig, PageToolDeps } from "../types";
import { assertLearningAllowed, forbidden, originAllowed, pageOrigin } from "./sites";
import { checkExtractor, checkName, checkNote, parseStoredFields } from "./validate";

export interface KnowledgeToolOptions {
  /** How long `allow` waits for the user (default 60 s). */
  askTimeoutMs?: number;
  /** A refused origin is not asked again by the same launch within this time (default 10 min). */
  askAgainMs?: number;
}

const NO_ORIGIN = "Pass origin, or open a page first";

function originFor(ctx: ToolCtx, given: string | undefined, allowAll: boolean): string {
  const g = given?.trim();
  if (g === "*") {
    if (!allowAll) throw browserError("invalid_args", "origin * is only for list");
    return "*";
  }
  if (g) {
    const o = pageOrigin(g) ?? (/^https?:\/\/[^/]+$/i.test(g) ? g.replace(/\/+$/, "") : undefined);
    if (!o) throw browserError("invalid_args", `Not an origin: ${g}; use scheme://host[:port]`);
    return o;
  }
  try {
    const rec = getBrowserService().resolveTab(ctx.caller.launchId, undefined, "read");
    const o = pageOrigin(rec.url);
    if (o) return o;
  } catch {
    // no tab: fall through
  }
  throw browserError("invalid_args", NO_ORIGIN);
}

export function createKnowledgeTools(
  stores: BrowserStores,
  settings: () => BrowserConfig,
  deps: PageToolDeps,
  opts: KnowledgeToolOptions = {},
): AnyTool[] {
  const askTimeoutMs = opts.askTimeoutMs ?? 60_000;
  const askAgainMs = opts.askAgainMs ?? 10 * 60_000;
  const asked = new Map<string, number>();

  async function allow(ctx: ToolCtx, origin: string): Promise<string> {
    if (originAllowed(settings().knowledgeSites, origin)) return `${origin} is already on the list.`;
    const launch = ctx.caller.launchId ?? "anonymous";
    const key = `${launch}|${origin}`;
    const last = asked.get(key);
    const refused = `The user did not allow site knowledge for ${origin}.`;
    if (last !== undefined && deps.now() - last < askAgainMs) throw forbidden(refused);
    asked.set(key, deps.now());
    const who = (ctx.caller.launchId ? deps.titleOf(ctx.caller.launchId) : undefined) ?? "A session";
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), askTimeoutMs);
    const onAbort = () => timeout.abort();
    ctx.signal.addEventListener("abort", onAbort);
    let answer: { ok: boolean; reason?: string };
    try {
      answer = await ctx.mctx.confirm.ask(
        { title: "Site knowledge", message: `${who} wants to remember how ${origin} works.`, ok: "Allow", cancel: "Not now" },
        { signal: timeout.signal },
      );
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
    }
    const waitedOut = timeout.signal.aborted && !ctx.signal.aborted;
    if (!answer.ok && (waitedOut || answer.reason === "noWindow")) {
      throw browserError("timeout", `No answer from the user; ask them to allow ${origin} in the Browser view (More > Learn this site).`);
    }
    if (!answer.ok) throw forbidden(refused);
    const sites = settings().knowledgeSites;
    if (!originAllowed(sites, origin)) {
      await ctx.mctx.config.patch({ browser: { knowledgeSites: [...sites, origin] } });
    }
    return `Allowed ${origin}: it is on the site knowledge list.`;
  }

  const notes = ptool({
    name: "browser_notes",
    title: "Site notes",
    description:
      "Short facts about how a site works (login flow, where a control is, a quirk), kept per origin for later sessions. Never put credentials in a note. Saving works only on sites the user enabled; allow asks the user to enable the current site.",
    input: z.object({
      action: z.enum(["set", "list", "remove", "allow"]).optional().describe("Default list."),
      name: z.string().optional().describe("Note name, 1..40 characters."),
      text: z.string().optional().describe("Note text, 1..500 characters, one paragraph."),
      origin: z.string().optional().describe("Default the tab origin; * lists every origin."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const action = a.action ?? "list";
      if (action === "list") {
        const origin = originFor(ctx, a.origin, true);
        const rows = stores.notes.list(origin === "*" ? undefined : origin);
        if (!rows.length) return "No notes.";
        const byOrigin = new Map<string, typeof rows>();
        for (const r of rows) byOrigin.set(r.origin, [...(byOrigin.get(r.origin) ?? []), r]);
        const blocks = [...byOrigin].map(([o, list]) =>
          [o, ...list.sort((x, y) => y.updatedAt - x.updatedAt || x.name.localeCompare(y.name)).map((r) => `  ${r.name}: ${r.text}`)].join("\n"),
        );
        return blocks.join("\n");
      }
      const origin = originFor(ctx, a.origin, false);
      if (action === "allow") return allow(ctx, origin);
      if (action === "remove") {
        const name = checkName(a.name, "A note");
        return stores.notes.remove(origin, name) ? `Removed note ${name} (${origin})` : `No note ${name} for ${origin}`;
      }
      const name = checkName(a.name, "A note");
      assertLearningAllowed(settings().knowledgeSites, origin);
      const text = checkNote(stores, origin, name, a.text);
      stores.notes.put(origin, name, text);
      return `Saved note ${name} for ${origin} (${stores.notes.countFor(origin)} of 20)`;
    },
  });

  const extractor = ptool({
    name: "browser_extractor",
    title: "Site extractors",
    description:
      "Named sets of fields to read from a site, kept per origin. Run one with browser_extract recipe=<name>. fields is a JSON array of {name, target|selector|label|text, scope?, attr?, all?}.",
    input: z.object({
      action: z.enum(["set", "list", "remove"]).optional().describe("Default list."),
      name: z.string().optional().describe("Extractor name, 1..40 characters."),
      fields: z
        .union([z.array(z.record(z.string(), z.unknown())), z.string()])
        .optional()
        .describe("JSON array of 1..30 fields: {name, target|selector|label|text, scope?, attr? (text|value|href|src|alt|title), all?}."),
      origin: z.string().optional().describe("Default the tab origin; * lists every origin."),
    }),
    annotations: { readOnlyHint: false },
    handler(ctx, a) {
      const action = a.action ?? "list";
      if (action === "list") {
        const origin = originFor(ctx, a.origin, true);
        const rows = stores.extractors.list(origin === "*" ? undefined : origin);
        if (!rows.length) return "No extractors.";
        return rows.map((r) => `${r.origin}  ${r.name}: ${JSON.stringify(parseStoredFields(r.text))}`).join("\n");
      }
      const origin = originFor(ctx, a.origin, false);
      const name = checkName(a.name, "An extractor");
      if (action === "remove") {
        return stores.extractors.remove(origin, name) ? `Removed extractor ${name} (${origin})` : `No extractor ${name} for ${origin}`;
      }
      assertLearningAllowed(settings().knowledgeSites, origin);
      const fields = checkExtractor(stores, origin, name, a.fields);
      stores.extractors.put(origin, name, JSON.stringify(fields));
      return `Saved extractor ${name} for ${origin} (${fields.length} fields)`;
    },
  });

  return [notes, extractor];
}
