import { isAbsolute } from "node:path";
import type { CdpSession } from "@kedalion/cdp";
import { z } from "zod";
import { type BrowserStores, browserError } from "../../ext/g1";
import { callKd, challengeNote, renderGrids } from "../../ext/g6";
import { matchCandidates } from "../../ext/g7";
import { parseStoredFields, type ExtractorField } from "../../knowledge/validate";
import { clampInt, pageSession } from "../common/session";
import { ptool } from "../common/tool";
import { writeSaveTo } from "../common/files";

const TAB = z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab.");
const FRAME = z
  .string()
  .optional()
  .describe("Read inside a cross-origin iframe of the tab instead of the page: its number (1, 2, ..., see browser_tabs frames=true) or part of its URL.");

interface Markdown {
  title: string;
  url: string;
  markdown: string;
  error?: string;
}

const q = (v: unknown): string => JSON.stringify(v ?? null);

const READ = `
const val = (el) => {
  let v;
  if (attr === 'text') v = (el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
  else if (attr === 'value') v = el.value ?? el.getAttribute('value');
  else if (attr === 'href') v = el.href || el.getAttribute('href');
  else if (attr === 'src') v = el.currentSrc || el.src || el.getAttribute('src');
  else v = el.getAttribute(attr);
  if (typeof v === 'string' && v.length > 1000) v = v.slice(0, 1000) + ' [cut]';
  return v === undefined ? null : v;
};
return all ? els.slice(0, 200).map(val) : (els[0] ? val(els[0]) : null);`;

const readIn = (els: string, attr: string, all: boolean): string => `(() => { const attr = ${q(attr)}; const all = ${all}; const els = ${els}; ${READ} })()`;

/** Reads one recipe field in the page: the first match (all matches with `all`), attached but not required to be visible. */
const siteOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

async function readField(session: CdpSession, f: ExtractorField, stores: BrowserStores, origin: string): Promise<unknown> {
  let { selector, label, text } = f;
  if (f.target) {
    const t = stores.targets.get(origin, f.target);
    if (!t) return f.all ? [] : null;
    selector = t.selector ?? undefined;
    label = t.label ?? undefined;
    text = t.text ?? undefined;
  }
  const attr = f.attr ?? "text";
  const all = f.all === true;
  const empty = all ? [] : null;
  if (selector) {
    const els = `(() => { const root = ${f.scope ? `kd.scopeEl(${q(f.scope)})` : "document"}; if (!root) return []; try { return [...root.querySelectorAll(${q(selector)})]; } catch (e) { return []; } })()`;
    return (await callKd<unknown>(session, readIn(els, attr, all))) ?? empty;
  }
  const query = label ?? text;
  if (!query) return empty;
  const kind = label ? "field" : "text";
  const cands = (await callKd<Array<{ i: number; text: string; texts: string[] }>>(session, `kd.cands(${q(kind)}, ${q(f.scope)}, null)`)) ?? [];
  const m = matchCandidates(query, cands.map((c) => ({ ref: String(c.i), desc: c.text, texts: c.texts?.length ? c.texts : [c.text] })));
  if (!m) return empty;
  const idx = m.hits.map((h) => Number(h.ref));
  return (await callKd<unknown>(session, readIn(`${q(idx)}.map((i) => kd.last[i]).filter(Boolean)`, attr, all))) ?? empty;
}

/** The first `size` characters from `offset`, with the paging tail when more follows. */
function pageText(text: string, offset: number, size: number): string {
  const start = Math.min(Math.max(offset, 0), text.length);
  const end = Math.min(start + size, text.length);
  const more = end < text.length ? `\n\n... [chars ${start}-${end} of ${text.length}] pass offset=${end} for the next part, or saveTo=<file> for all of it` : "";
  return `${text.slice(start, end)}${more}`;
}

export function createExtractTool(stores: BrowserStores) {
  return ptool({
    name: "browser_extract",
    title: "Extract page content",
    description:
      "The page content as Markdown: headings, paragraphs, lists, tables (as Markdown tables), links and images (![alt](real source)). Default the main content only (article, wiki body), without navigation. Long pages are paged with offset; saveTo writes the whole Markdown to a file. grid=true returns the grids and tables of the scope (default the whole page) as TSV with their header row instead, including SmartGWT grids such as a History list with State and Error; only the rows the page has rendered. recipe=<name> returns the fields of a saved extractor (browser_extractor) of this site as JSON instead.",
    input: z.object({
      tab: TAB,
      main: z.boolean().optional().describe("Only the main content (article, main, wiki body), default true (inside a frame: false, the whole frame)."),
      scope: z.string().optional().describe("CSS selector or text of the container to use instead of the main content."),
      frame: FRAME,
      grid: z.boolean().optional().describe("Return the grids and tables of the scope as TSV (header row first) instead of Markdown."),
      minRows: z.number().optional().describe("With grid=true: leave out grids with fewer rows (default 2 for the whole page, 1 with a scope); the ids of the left-out grids are listed."),
      maxChars: z.number().optional().describe("Characters to return, default 12000, 500 to 19000."),
      offset: z.number().optional().describe("First character to return, default 0."),
      saveTo: z.string().optional().describe("Absolute file path: write the whole result there and return only its path and size."),
      recipe: z.string().optional().describe("Name of a saved extractor of the tab's site (browser_extractor list): returns its fields as JSON."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      const { rec, session, service } = await pageSession(ctx, a.tab, "read", a.frame ? { frame: a.frame } : undefined);
      const size = clampInt(a.maxChars, 500, 19_000, 12_000);
      const offset = clampInt(a.offset, 0, Number.MAX_SAFE_INTEGER, 0);

      if (a.recipe) {
        let origin = "";
        try {
          origin = new URL(rec.url).href;
        } catch {
          // about:blank and the like have no origin
        }
        const row = origin ? stores.extractors.get(origin, a.recipe) : undefined;
        if (!row) {
          const other = stores.extractors.list().find((r) => r.name === a.recipe);
          if (other && other.origin !== origin) {
            throw browserError("invalid_args", `Extractor "${a.recipe}" belongs to ${other.origin}, the tab is on ${siteOf(origin) || "no site"}`);
          }
          throw browserError("not_found", `No extractor "${a.recipe}" for ${siteOf(origin) || "this tab"}. Use browser_extractor list.`);
        }
        const fields = parseStoredFields(row.text);
        const out: Record<string, unknown> = {};
        const missing: string[] = [];
        for (const f of fields) {
          const v = await readField(session, f, stores, origin);
          out[f.name] = v;
          if (v === null || (Array.isArray(v) && v.length === 0)) missing.push(f.name);
        }
        const page = await callKd<{ title: string; url: string }>(session, "({ title: document.title, url: location.href })");
        const head = `Title: ${page?.title ?? rec.title}\nURL: ${page?.url ?? rec.url}`;
        const json = JSON.stringify(out, null, 2);
        const tail = missing.length ? `\nMissing: ${missing.join(", ")} (the page may have changed; fix it with browser_extractor set)` : "";
        if (a.saveTo) {
          const file = await writeSaveTo(a.saveTo, `${json}\n`);
          return `${head}\nSaved ${json.length} chars of JSON to ${file}${tail}`;
        }
        return { text: `${head}\n\n${pageText(json, offset, size)}${tail}`, hint: "Pass a smaller maxChars, or saveTo=<file> for all of it." };
      }

      const scope = a.scope;
      const main = a.frame ? a.main === true : a.main !== false;
      if (a.saveTo && !isAbsolute(a.saveTo)) throw browserError("invalid_args", `Pass an absolute path, not ${a.saveTo}`);
      if (a.grid) {
        const minRows = a.minRows !== undefined ? clampInt(a.minRows, 1, 1000, 2) : "null";
        const g = await callKd<{ grids?: import("../../ext/g6").PageGrid[]; skipped?: string[]; error?: string }>(
          session,
          `kd.grids(${q(scope)}, ${scope || a.frame ? false : a.main === true}, ${minRows})`,
        );
        if (g?.error) throw browserError("not_found", g.error);
        const tsv = renderGrids(g?.grids ?? [], 19_000, g?.skipped);
        if (a.saveTo) {
          const file = await writeSaveTo(a.saveTo, `${tsv}\n`);
          return `Saved ${tsv.length} chars of TSV to ${file}`;
        }
        return tsv;
      }

      const md = await callKd<Markdown>(session, `kd.markdown(${q(scope)}, ${scope ? false : main})`);
      if (md?.error) throw browserError("not_found", md.error);
      const challenge = await callKd<string | null>(session, "kd.challenge()");
      if (challenge) service.notifyWaiting(rec.id, "bot");
      const head = `Title: ${md.title}\nURL: ${md.url}${challenge ? `\n${challengeNote(challenge)}` : ""}`;
      if (a.saveTo) {
        const file = await writeSaveTo(a.saveTo, `# ${md.title}\n\nSource: ${md.url}\n\n${md.markdown}\n`);
        return `${head}\nSaved ${md.markdown.length} chars of Markdown to ${file}`;
      }
      const body = pageText(md.markdown, offset, size);
      return { text: `${head}\n\n${body || "(no content found; try main=false or a scope)"}`, hint: "Pass a smaller maxChars." };
    },
  });
}
