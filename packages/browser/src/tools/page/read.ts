import { isAbsolute } from "node:path";
import type { AnyTool } from "@kedalion/core";
import { toolError } from "@kedalion/mcp/registry";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { callKd, clampMaxChars, renderSnapshot, SNAPSHOT_SECTIONS, type PageSnapshot } from "../../ext/g6";
import { compactUrl } from "../../decoders";
import { describeEval, runtimeEval } from "../../ext/g7";
import { getBrowserService } from "../../holder";
import type { PageToolDeps } from "../../types";
import { writeSaveTo } from "../common/files";
import { callerOf, clampInt, pageSession, resolveTab, sleep } from "../common/session";
import { ptool } from "../common/tool";
import { screenshot } from "./screenshot";

const TAB = z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab.");
const FRAME = z
  .string()
  .optional()
  .describe("Read inside a cross-origin iframe of the tab instead of the page: its number (1, 2, ..., see browser_tabs frames=true) or part of its URL.");

const originOf = (url: string): string | undefined => {
  if (!/^https?:/i.test(url)) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

export const WAIT_DEFAULT_MS = 10_000;

export function createReadTools(deps: PageToolDeps): AnyTool[] {
  const shot = ptool({
    name: "browser_screenshot",
    title: "Screenshot a page",
    description:
      "Screenshot of the page as a PNG: the viewport, the whole page (fullPage), one element (selector) or a rectangle (clip=x,y,width,height in page pixels). A selector shot covers the element and everything drawn outside its box by absolutely positioned children (SmartGWT containers), so it shows the whole widget; exact=true uses the element box only. scale (0.1 to 3) shrinks or enlarges the image; images are capped at 1600 px and 2 MB. pdf=true prints the page to a PDF file in the Downloads folder instead (no image; not with selector or clip).",
    input: z.object({
      tab: TAB,
      fullPage: z.boolean().optional(),
      selector: z.string().optional().describe("CSS selector of one element."),
      exact: z.boolean().optional().describe("With selector: only the element box, not its overflowing children."),
      clip: z.string().optional().describe('Rectangle "x,y,width,height" in page pixels (with selector: relative to the element).'),
      scale: z.number().optional().describe("Image scale, 0.1 to 3, default 1."),
      pdf: z.boolean().optional().describe("Save the page as a PDF instead of an image."),
    }),
    annotations: { readOnlyHint: false },
    handler: (ctx, a) => screenshot(ctx, a, deps.now()),
  });

  const snapshot = ptool({
    name: "browser_snapshot",
    title: "Snapshot a page",
    description:
      "Text snapshot of the page: title, url, a bot-check warning when one covers the page, headings, form fields (ref, password values masked), Clickable elements (buttons, links, tabs, td/div clickables, menu items, each with a ref e1.. usable by browser_click/type/fill/select until the next snapshot or navigation; runs of more than 6 similar items such as tiles or checkboxes are folded into a count, section=clickable lists all), links (30 per page), images (img and CSS background images with ref, name, alt, size, loaded state, nearest heading and real source; sprite sheets with their cells) and visible text, pruned to maxChars. main=true limits it to the main content (article, wiki body) without navigation; scope limits it to a container (selector or its text); section limits it to headings, fields, clickable, links, images, grid or text (section=grid returns the grids and tables of the scope as TSV with their header row, including SmartGWT grids; only the rows the page has rendered); limit and offset page Clickable, Links and Images. loadLazy scrolls the page first so lazy images load.",
    input: z.object({
      tab: TAB,
      maxChars: z.number().optional().describe("Budget of the snapshot, default 8000, 200 to 19000."),
      scope: z.string().optional().describe("CSS selector or text of a container."),
      main: z.boolean().optional().describe("Only the main content (article, main, wiki body), without navigation and sidebars. Inside a frame the whole frame is read unless main=true."),
      section: z.enum(SNAPSHOT_SECTIONS as unknown as [string, ...string[]]).optional().describe("Only this section."),
      limit: z.number().optional().describe("Items of Clickable, Links and Images, default 60, 30 and 30."),
      offset: z.number().optional().describe("Items of Clickable, Links and Images to skip."),
      loadLazy: z.boolean().optional().describe("Scroll through the page first so lazy-loaded images load (up to 20 seconds)."),
      minRows: z.number().optional().describe("With section=grid: leave out grids with fewer rows (default 2 for the whole page, 1 with a scope); the ids of the left-out grids are listed."),
      frame: FRAME,
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const { rec, session, service } = await pageSession(ctx, a.tab, "read", a.frame ? { frame: a.frame } : undefined);
      const section = a.section;
      if (a.loadLazy) await callKd(session, "kd.loadLazy()", { timeoutMs: 20_000 });
      const minRows = a.minRows !== undefined ? clampInt(a.minRows, 1, 1000, 2) : "null";
      const args = [JSON.stringify(a.scope ?? null), !section || section === "clickable", a.main === true, !section || section === "images", section === "grid", minRows];
      const snap = await callKd<PageSnapshot & { error?: string }>(session, `kd.snapshot(${args.join(", ")})`, { timeoutMs: 15_000 });
      if (snap?.error) throw browserError("not_found", snap.error);
      const limit = a.limit !== undefined ? clampInt(a.limit, 1, 1000, 60) : undefined;
      const offset = a.offset !== undefined ? clampInt(a.offset, 0, 1_000_000, 0) : undefined;
      let text = renderSnapshot(snap, {
        maxChars: clampMaxChars(a.maxChars),
        ...(section ? { section } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(a.minRows !== undefined ? { minRows: clampInt(a.minRows, 1, 1000, 2) } : {}),
      });
      if (snap.challenge) service.notifyWaiting(rec.id, "bot");
      const origin = originOf(snap.url ?? rec.url);
      const hint = origin ? deps.knowledgeHint(callerOf(ctx), origin) : "";
      if (hint) text = `${text}\n\n${hint}`;
      return { text, hint: "Pass a smaller maxChars." };
    },
  });

  const consoleTool = ptool({
    name: "browser_console",
    title: "Read console messages",
    description: "Console messages of the tab (newest last). Each line starts with its id; pass since=<id> for later messages.",
    input: z.object({
      tab: TAB,
      level: z.enum(["log", "info", "warn", "error", "debug"]).optional(),
      since: z.number().optional().describe("Only messages with an id above this."),
      limit: z.number().optional().describe("Newest N messages, default 50."),
      text: z.string().optional().describe("Only messages containing this text."),
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      const rec = await resolveTab(ctx, a.tab, "read", { skipGuard: true });
      const events = getBrowserService().events(rec.id);
      if (!events) throw browserError("unknown_tab", `Unknown tab: ${rec.id}. Use browser_tabs to list the tabs.`);
      const entries = events.console.entries({
        ...(a.since !== undefined ? { since: Math.max(0, Math.trunc(a.since)) } : {}),
        limit: clampInt(a.limit, 1, 1000, 50),
        filter: { ...(a.level ? { level: a.level } : {}), ...(a.text ? { text: a.text } : {}) },
      });
      if (!entries.length) return "No console messages.";
      const lines = entries.map(
        (e) =>
          `#${e.id} [${e.level}]${e.frame ? ` {${e.frame}}` : ""} ${e.text}${e.source ? `  (${e.source.url}:${e.source.line})` : ""}${e.stack ? `\n${e.stack.split("\n").map((l) => `    ${l}`).join("\n")}` : ""}`,
      );
      return { text: lines.join("\n"), hint: "Pass a smaller limit, or since=<last id> for newer messages." };
    },
  });

  const evalTool = ptool({
    name: "browser_eval",
    title: "Evaluate JavaScript",
    description: "Evaluate a JavaScript expression in the page and return the result as text. saveTo writes the whole result to a file instead (for large results).",
    input: z.object({
      tab: TAB,
      expression: z.string(),
      awaitPromise: z.boolean().optional().describe("Wait for a returned promise, default true."),
      timeoutMs: z.number().optional().describe("Default 10000, 100 to 60000."),
      saveTo: z.string().optional().describe("Absolute file path: write the whole result there and return only its path and size."),
      frame: FRAME,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (a.saveTo !== undefined && !isAbsolute(a.saveTo)) throw browserError("invalid_args", `Pass an absolute path, not ${a.saveTo}`);
      const { session } = await pageSession(ctx, a.tab, "read", a.frame ? { frame: a.frame } : undefined);
      const r = describeEval(
        await runtimeEval(session, a.expression, { awaitPromise: a.awaitPromise !== false, timeoutMs: clampInt(a.timeoutMs, 100, 60_000, 10_000) }),
      );
      if (!r.ok) return toolError(r.text);
      if (a.saveTo) {
        const file = await writeSaveTo(a.saveTo, r.text);
        return `Saved the result (${r.text.length} chars) to ${file}`;
      }
      return { text: r.text, hint: "Return less from the expression, or pass saveTo=<file path> to get all of it in a file." };
    },
  });

  const waitFor = ptool({
    name: "browser_wait_for",
    title: "Wait for the page",
    description:
      'Wait until an element (selector) exists, the page text (or only the text of scope) contains text, or the JavaScript expression eval is truthy (e.g. a History row State cell reads Finished); fails after timeoutMs. gone=true waits until that text or selector is no longer visible (e.g. a "Loading..." overlay). idle=true waits until no XHR/fetch request has been pending for 500ms (alone or after the other condition).',
    input: z.object({
      tab: TAB,
      selector: z.string().optional(),
      text: z.string().optional(),
      scope: z.string().optional().describe("With text: only look inside this container (CSS selector), e.g. a grid id."),
      eval: z.string().optional().describe("JavaScript expression evaluated in the page every 150ms; the wait ends when it is truthy (with gone=true: falsy). A promise is awaited."),
      gone: z.boolean().optional().describe("Wait until the text, selector or eval is no longer visible/truthy."),
      idle: z.boolean().optional().describe("Wait until no XHR/fetch is pending for 500ms."),
      ignore: z.string().optional().describe("With idle: URL text of requests that do not count as pending (pollers, long polls); comma separated."),
      timeoutMs: z.number().optional().describe("Default 10000, 100 to 60000."),
      frame: FRAME,
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session, service } = await pageSession(ctx, a.tab, "read", a.frame ? { frame: a.frame } : undefined);
      const { selector, text, scope } = a;
      const evalExpr = a.eval;
      const gone = a.gone === true;
      const idle = a.idle === true;
      if (!selector && !text && !idle && !evalExpr) throw browserError("invalid_args", "Pass selector, text, eval or idle.");
      const what = evalExpr
        ? `eval ${JSON.stringify(evalExpr.length > 60 ? `${evalExpr.slice(0, 57)}...` : evalExpr)}`
        : selector
          ? `element ${selector}`
          : `text "${text}"`;
      const present = evalExpr
        ? `(async () => { try { return !!(await (${evalExpr})); } catch (e) { return false; } })()`
        : selector
          ? `(() => { try { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; if (!${gone}) return true; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; } catch (e) { return false; } })()`
          : `((${scope ? `document.querySelector(${JSON.stringify(scope)})` : "document.body"})?.innerText ?? '').includes(${JSON.stringify(text)})`;
      const ignore = (a.ignore ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      const pendingList = () =>
        (service.events(rec.id)?.network.entries() ?? []).filter(
          (e) => !e.done && !e.failed && /^(xhr|fetch)$/i.test(e.type ?? "") && Date.now() - (e.startedAt ?? Date.now()) < 30_000 && !ignore.some((x) => e.url.toLowerCase().includes(x)),
        );
      const timeout = clampInt(a.timeoutMs, 100, 60_000, WAIT_DEFAULT_MS);
      const deadline = Date.now() + timeout;
      let quietSince = 0;
      let conditionMet = !selector && !text && !evalExpr;
      for (;;) {
        if (!conditionMet) {
          const r = describeEval(await runtimeEval(session, present, { returnByValue: true, awaitPromise: !!evalExpr, timeoutMs: 5000 }));
          if (!r.ok) return toolError(r.text);
          conditionMet = gone ? r.value !== true : r.value === true;
        }
        if (conditionMet && idle) {
          if (pendingList().length === 0) {
            quietSince ||= Date.now();
            if (Date.now() - quietSince >= 500) return `${selector || text || evalExpr ? `${what} ${gone ? "gone" : "found"}; ` : ""}network idle`;
          } else quietSince = 0;
        } else if (conditionMet) return gone ? `Gone: ${what}` : `Found ${what}`;
        if (Date.now() >= deadline) {
          const still = conditionMet && idle ? pendingList().slice(0, 3).map((e) => `${e.method} ${compactUrl(e.url).slice(0, 100)}`) : [];
          throw browserError(
            "timeout",
            `Timed out after ${timeout}ms waiting for ${conditionMet ? "network idle" : `${what}${gone ? " to disappear" : ""}`}${still.length ? `. Still pending: ${still.join(" | ")}; pass ignore=<url text> to skip pollers` : ""}`,
          );
        }
        await sleep(150);
      }
    },
  });

  return [shot, snapshot, consoleTool, evalTool, waitFor];
}
