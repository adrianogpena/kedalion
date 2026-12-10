import { isAbsolute, relative } from "node:path";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { callKd, type PageImages } from "../../ext/g6";
import { callerOf, clampInt, pageSession } from "../common/session";
import { ptool } from "../common/tool";
import { elementImage, resolveUrl } from "./image";
import { defaultDir, downloadAll, kb } from "./resource";

const q = (v: unknown): string => JSON.stringify(v ?? null);

export function createDownloadTool() {
  return ptool({
    name: "browser_download",
    title: "Download files",
    description:
      "Save files through the browser (its cookies and session, so sites that refuse plain downloads still work): one url, the image of a ref/selector, or every image of the page (images=true, main content by default, sprite sheets included). Files are named after the URL with the extension of their real type (servers often send WebP under .png names); png=true converts images to PNG. Default folder Downloads/kedalion/<host>.",
    input: z.object({
      tab: z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab."),
      url: z.string().optional().describe("URL of one file."),
      ref: z.string().optional().describe("Ref of an image (its source is saved)."),
      selector: z.string().optional().describe("CSS selector of an image."),
      images: z.boolean().optional().describe("Every image of the main content (or scope, or the whole page with main=false)."),
      main: z.boolean().optional().describe("With images=true: only the main content, default true."),
      scope: z.string().optional().describe("With images=true: CSS selector or text of the container."),
      dir: z.string().optional().describe("Absolute folder to save into; default Downloads/kedalion/<host>."),
      png: z.boolean().optional().describe("Convert images to PNG (first frame of an animation)."),
      limit: z.number().optional().describe("Most files to save with images=true, default 200."),
    }),
    annotations: { readOnlyHint: false },
    async handler(ctx, a) {
      if (!a.url && !a.ref && !a.selector && !a.images) throw browserError("invalid_args", "Pass url, ref, selector or images=true.");
      if (a.dir !== undefined && !isAbsolute(a.dir)) throw browserError("invalid_args", `Pass an absolute path, not ${a.dir}`);
      const { rec, session, service } = await pageSession(ctx, a.tab, "read");
      const pageUrl = rec.url;
      let urls: string[] = [];
      if (a.url) urls = [resolveUrl(a.url, pageUrl)];
      else if (a.ref || a.selector) {
        const el = await elementImage(session, { ref: a.ref, selector: a.selector });
        let src = el.src;
        if (!src) {
          const bg = await callKd<string | null>(
            session,
            `(() => { const el = ${a.ref ? `kd.byRef(${q(a.ref)})` : `document.querySelector(${q(a.selector)})`}; const m = /url\\(["']?([^"')]+)/.exec(getComputedStyle(el).backgroundImage || ''); return m ? new URL(m[1], location.href).href : ''; })()`,
          );
          src = bg ?? "";
        }
        if (!src) throw browserError("not_found", "The element has no image source.");
        urls = [src];
      } else {
        const scope = a.scope;
        const main = scope ? false : a.main !== false;
        const list = await callKd<PageImages & { error?: string }>(session, `kd.images(${q(scope)}, ${main})`);
        if (list?.error) throw browserError("not_found", list.error);
        urls = [...new Set([...list.sprites.map((s) => s.sheet), ...list.images.map((i) => i.src)])].filter((u) => /^https?:/i.test(u));
      }
      const limit = clampInt(a.limit, 1, 10_000, 200);
      const dropped = Math.max(urls.length - limit, 0);
      urls = urls.slice(0, limit);
      if (!urls.length) throw browserError("not_found", "No images found; try main=false or loadLazy with browser_snapshot first.");
      const dir = a.dir ?? defaultDir(service.downloadsDir(), pageUrl);
      const saved = await downloadAll(session, urls, dir, a.png === true, ctx.signal);
      const ok = saved.filter((s) => s.path);
      const lines = saved.map((s) => (s.path ? `saved ${relative(dir, s.path)} (${s.mime ?? "?"}, ${kb(s.bytes ?? 0)})` : `FAILED ${s.url}: ${s.error}`));
      const warning = service.profileWarning(callerOf(ctx));
      return `${ok.length} of ${saved.length} saved in ${dir}${dropped ? ` (${dropped} more not saved; raise limit)` : ""}\n${lines.join("\n")}${warning ? `\n${warning}` : ""}`;
    },
  });
}
