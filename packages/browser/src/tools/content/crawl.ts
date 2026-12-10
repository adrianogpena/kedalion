import { stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { callKd, type PageImages } from "../../ext/g6";
import type { PageToolDeps } from "../../types";
import { normaliseAddress } from "../common/address";
import { writeAtomic } from "../common/files";
import { callerOf, clampInt, readyService, resolveTab, sleep } from "../common/session";
import { ptool } from "../common/tool";
import { loadReport } from "../page/tabs";
import { defaultDir, downloadAll } from "./resource";

/** Whether `url` matches a crawl pattern: full URL or path, `*` matches anything, else a prefix (case-insensitive). */
export function matchesPattern(url: string, pattern: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const subject = /^https?:/i.test(pattern) ? `${u.origin}${u.pathname}${u.search}` : `${u.pathname}${u.search}`;
  if (!pattern.includes("*")) return subject.toLowerCase().startsWith(pattern.toLowerCase());
  const rx = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
  return rx.test(subject);
}

/** The default crawl pattern: the folder of the start page, e.g. https://x/guide/ for https://x/guide/intro. */
export function defaultPattern(start: string): string {
  const u = new URL(start);
  return `${u.origin}${u.pathname.replace(/[^/]*$/, "")}`;
}

/** The URL without its #fragment, for de-duplication. */
export const pageKey = (url: string): string => url.replace(/#.*$/, "");

const NOT_PAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|pdf|zip|rar|7z|gz|mp3|mp4|webm|exe|msi|css|js|json|xml)$/i;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "page";
const q = (v: unknown): string => JSON.stringify(v ?? null);

const why = (e: string): string => {
  if (/timed? ?out|timeout/i.test(e)) return `timeout (${e})`;
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(e)) return `host not found (${e})`;
  if (/ERR_CONNECTION|ECONN|refused/i.test(e)) return `connection refused or reset (${e})`;
  if (/ERR_CERT|SSL|certificate/i.test(e)) return `certificate error (${e})`;
  return e;
};
const httpWhy = (code: number): string =>
  code === 401
    ? "HTTP 401 login required"
    : code === 403
      ? "HTTP 403 forbidden (login, robots or bot protection)"
      : code === 404
        ? "HTTP 404 not found"
        : code === 429
          ? "HTTP 429 rate limited: raise delayMs"
          : code >= 500
            ? `HTTP ${code} server error`
            : `HTTP ${code}`;

interface Markdown {
  title: string;
  url: string;
  markdown: string;
  error?: string;
}

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

export function createCrawlTool(deps: PageToolDeps) {
  return ptool({
    name: "browser_crawl",
    title: "Crawl a site",
    description:
      "Follow the links of a site and save each page as Markdown (main content, tables kept) in a folder, with an index.md; images=true also saves each page's images and points the Markdown at the local files. Starts at url (default the current page), follows links matching pattern (default the start page's folder) up to depth and maxPages, waiting delayMs between pages, in its own background tab. Stops at a bot check, after maxSeconds or after maxMb, and says so; failures and skipped links are listed with a reason, and the saved files are checked on disk.",
    input: z.object({
      tab: z.string().optional().describe("Tab id from browser_tabs; its page is the start page when url is not given."),
      url: z.string().optional().describe("Start page, default the current page of the tab."),
      pattern: z.string().optional().describe("Links to follow: a URL or path prefix, * matches anything (e.g. /wiki/*). Default the folder of the start page."),
      maxPages: z.number().optional().describe("Most pages to save, default 20, at most 300."),
      depth: z.number().optional().describe("Link hops from the start page, default 2, at most 10."),
      delayMs: z.number().optional().describe("Pause between pages, default 800, at least 250."),
      maxSeconds: z.number().optional().describe("Wall-clock budget, default 300, 10 to 1800; the crawl stops after the page in progress."),
      maxMb: z.number().optional().describe("Size budget for the saved Markdown and images, default 50, 1 to 500."),
      images: z.boolean().optional().describe("Also save the images of each page (images/ folder)."),
      main: z.boolean().optional().describe("Only the main content of each page, default true."),
      scope: z.string().optional().describe("CSS selector or text of the container to save instead of the main content."),
      dir: z.string().optional().describe("Absolute folder to save into; default Downloads/kedalion/<host>/crawl-<time>."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (a.dir !== undefined && !isAbsolute(a.dir)) throw browserError("invalid_args", `Pass an absolute path, not ${a.dir}`);
      const service = await readyService();
      const caller = callerOf(ctx);
      const noStart = () => browserError("invalid_url", "Pass url (http or https), or open the start page first.");
      let start: string | undefined;
      if (a.url) start = normaliseAddress(a.url, { allowFile: false });
      else {
        const from = await resolveTab(ctx, a.tab, "read", { skipGuard: true }).catch(() => undefined);
        start = from?.url;
      }
      if (!start || !/^https?:/i.test(start)) throw noStart();
      const pattern = a.pattern ?? defaultPattern(start);
      const maxPages = clampInt(a.maxPages, 1, 300, 20);
      const depthMax = clampInt(a.depth, 0, 10, 2);
      const delay = clampInt(a.delayMs, 250, 600_000, 800);
      const begun = deps.now();
      const deadline = begun + clampInt(a.maxSeconds, 10, 1800, 300) * 1000;
      const byteBudget = clampInt(a.maxMb, 1, 500, 50) * 1_048_576;
      const scope = a.scope;
      const main = scope ? false : a.main !== false;
      const dir = a.dir ?? defaultDir(service.downloadsDir(), start, `crawl-${stamp(begun)}`);
      const imgDir = join(dir, "images");

      const opened = await service.openTab(caller, "about:blank", { activate: false, newTab: true });
      const tab = opened.tab.id;
      service.pin(caller, tab, true, false);
      const session = service.session(tab);
      const queue: Array<{ url: string; depth: number }> = [{ url: start, depth: 0 }];
      const seen = new Set([pageKey(start)]);
      const index: string[] = [];
      const failures: string[] = [];
      const saved: string[] = [];
      const imageFiles = new Map<string, string>();
      const skipped = { outsidePattern: 0, notAPage: 0, alreadySeen: 0, depthLimit: 0 };
      let bytes = 0;
      let stopped = "";
      try {
        while (queue.length && index.length < maxPages) {
          if (ctx.signal.aborted) {
            stopped = "Stopped: the call was canceled; saved pages are kept.";
            break;
          }
          if (deps.now() > deadline) {
            stopped = "Stopped: the maxSeconds budget ran out; saved pages are kept.";
            break;
          }
          if (bytes > byteBudget) {
            stopped = "Stopped: the maxMb budget was reached; saved pages are kept.";
            break;
          }
          const { url, depth } = queue.shift()!;
          if (index.length || failures.length) await sleep(delay);
          const since = service.events(tab)?.network.entries({ limit: 1 }).at(-1)?.id ?? 0;
          const navError = await service.navigate(tab, url);
          if (navError) {
            failures.push(`${url}: ${why(navError)}`);
            continue;
          }
          const report = await loadReport(service, tab, since, { timeoutMs: 30_000 });
          if (report.includes("Bot check:")) {
            stopped = `Stopped at a bot check on ${url}: ask the user to complete it in the Browser view (tab ${tab}), then crawl again; saved pages are kept.`;
            break;
          }
          const status = /Status: (\d+)/.exec(report)?.[1];
          if (status && Number(status) >= 400) {
            failures.push(`${url}: ${httpWhy(Number(status))}`);
            continue;
          }
          const md = await callKd<Markdown>(session, `kd.markdown(${q(scope)}, ${main})`).catch((e: Error) => ({ error: e.message }) as Markdown);
          if (md?.error) {
            failures.push(`${url}: ${md.error}`);
            continue;
          }
          let text = md.markdown;
          if (a.images) {
            const list = await callKd<PageImages>(session, `kd.images(${q(scope)}, ${main})`).catch(() => ({ images: [], sprites: [] }) as PageImages);
            const wanted = [...new Set((list?.images ?? []).map((i) => i.src))].filter((u) => /^https?:/i.test(u) && !imageFiles.has(u));
            for (const s of await downloadAll(session, wanted, imgDir, false, ctx.signal)) {
              if (s.path) {
                imageFiles.set(s.url, relative(dir, s.path).replace(/\\/g, "/"));
                saved.push(s.path);
                bytes += s.bytes ?? 0;
              }
            }
            text = text.replace(/\]\((https?:[^)\s]+)\)/g, (m, u: string) => (imageFiles.has(u) ? `](${imageFiles.get(u)})` : m));
          }
          const file = `${String(index.length + 1).padStart(3, "0")}-${slug(md.title.replace(/\s+[-|–]\s+[^-|–]+$/, ""))}.md`;
          const body = `# ${md.title}\n\nSource: ${md.url}\n\n${text}\n`;
          await writeAtomic(join(dir, file), body);
          saved.push(join(dir, file));
          bytes += Buffer.byteLength(body);
          index.push(`- [${md.title.replace(/[[\]]/g, "")}](${file}) — ${md.url}`);
          const links = (await callKd<string[]>(session, "[...document.querySelectorAll('a[href]')].map((x) => x.href)")) ?? [];
          for (const l of links) {
            const key = pageKey(l);
            if (!/^https?:/i.test(key)) continue;
            let path: string;
            try {
              path = new URL(key).pathname;
            } catch {
              continue;
            }
            if (seen.has(key)) skipped.alreadySeen++;
            else if (NOT_PAGE.test(path)) skipped.notAPage++;
            else if (!matchesPattern(key, pattern)) skipped.outsidePattern++;
            else if (depth >= depthMax) skipped.depthLimit++;
            else {
              seen.add(key);
              queue.push({ url: key, depth: depth + 1 });
            }
          }
        }
      } finally {
        if (!stopped.startsWith("Stopped at a bot check")) {
          service.pin(caller, tab, false, false);
          await service.close(caller, tab, true).catch(() => undefined);
        }
      }
      await writeAtomic(
        join(dir, "index.md"),
        `# Crawl of ${start}\n\nPattern: ${pattern}\n\n${index.join("\n")}\n${failures.length ? `\n## Failed\n\n${failures.map((f) => `- ${f}`).join("\n")}\n` : ""}`,
      );
      let onDisk = 0;
      let missing = 0;
      for (const f of saved) (await stat(f).then((x) => x.size > 0, () => false)) ? onDisk++ : missing++;
      const skippedNote = Object.entries(skipped)
        .filter(([, n]) => n)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ");
      const left = queue.length ? `; ${queue.length} matching links not visited (raise maxPages or depth)` : "";
      const warning = service.profileWarning(caller);
      return [
        `${index.length} pages saved in ${dir} (index.md)${a.images ? `, ${imageFiles.size} images in images/` : ""}${left}. Pattern: ${pattern}`,
        `Verified on disk: ${onDisk} of ${saved.length} files (${(bytes / 1_048_576).toFixed(1)} MB)${missing ? `, ${missing} MISSING or empty` : ""}`,
        skippedNote ? `Links skipped: ${skippedNote}` : "",
        failures.length ? `Failed (${failures.length}):\n${failures.slice(0, 20).join("\n")}` : "",
        stopped,
        warning,
      ]
        .filter(Boolean)
        .join("\n");
    },
  });
}
