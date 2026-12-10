import type { CdpSession } from "@kedalion/cdp";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { callKd } from "../../ext/g6";
import { unknownRefMessage } from "../../ext/g7";
import { normaliseAddress } from "../common/address";
import { clampInt, pageSession, sleep, withTimeout } from "../common/session";
import { ptool } from "../common/tool";
import { fetchResource, fileNameFor, kb, toPng } from "./resource";

/** An absolute http(s) address; a relative one (`/a.png`, `../a.png`, `a.png`) is resolved against the page. */
export function resolveUrl(input: string, pageUrl: string): string {
  const text = input.trim();
  if (/^(\/|\.\/|\.\.\/|\?|#)/.test(text) && /^https?:/i.test(pageUrl)) return new URL(text, pageUrl).href;
  return normaliseAddress(text, { allowFile: false });
}

const q = (v: unknown): string => JSON.stringify(v ?? null);

/** The element behind a ref or selector: its image source (an img), or its box (anything else, e.g. a CSS background or sprite cell). */
export async function elementImage(
  session: CdpSession,
  by: { ref?: string | undefined; selector?: string | undefined },
): Promise<{ src: string; desc: string; box?: { x: number; y: number; width: number; height: number } }> {
  const find = by.ref ? `kd.byRef(${q(by.ref)})` : `document.querySelector(${q(by.selector)})`;
  const el = await callKd<{ tag: string; src: string; desc: string } | null>(
    session,
    `(() => { const el = ${find}; if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); return { tag: el.tagName, src: el.tagName === 'IMG' ? kd.srcOf(el) : '', desc: kd.desc(el) }; })()`,
  );
  if (!el) throw browserError("not_found", by.ref ? unknownRefMessage(by.ref) : `No element matches selector "${by.selector}".`);
  if (el.src) return { src: el.src, desc: el.desc };
  await sleep(150);
  const box = await callKd<{ x: number; y: number; width: number; height: number } | null>(
    session,
    `(() => { const el = ${find}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`,
  );
  if (!box || box.width < 1 || box.height < 1) throw browserError("not_actionable", `${el.desc} has no visible size.`);
  return { src: "", desc: el.desc, box };
}

export function createImageTool() {
  return ptool({
    name: "browser_image",
    title: "Show an image",
    description:
      "Show an image to you (returned as an image): an <img> or element by ref (from browser_snapshot images) or selector, or any image URL. Image files are fetched through the browser (its cookies; works where plain downloads are refused) and converted to PNG (first frame of an animation); CSS background images and sprite cells are captured from the page. Small images are scaled up to minSize px without smoothing.",
    input: z.object({
      tab: z.string().optional().describe("Tab id from browser_tabs; default your own most recent tab."),
      ref: z.string().optional().describe("Ref (e1..) of an image, sprite cell or any element."),
      selector: z.string().optional().describe("CSS selector of the element."),
      url: z.string().optional().describe("Image URL."),
      minSize: z.number().optional().describe("Scale small images up to at least this many px on the short side, default 128 (0 keeps the size), at most 1024."),
    }),
    annotations: { readOnlyHint: true },
    async handler(ctx, a) {
      if (!a.ref && !a.selector && !a.url) throw browserError("invalid_args", "Pass ref, selector or url.");
      const { rec, session } = await pageSession(ctx, a.tab, "read");
      const minSize = clampInt(a.minSize, 0, 1024, 128);
      let url = a.url ? resolveUrl(a.url, rec.url) : undefined;
      let label = url ?? "";
      if (!url) {
        const el = await elementImage(session, { ref: a.ref, selector: a.selector });
        label = el.desc;
        if (el.box) {
          const box = el.box;
          const scale = Math.min(Math.max(1, Math.ceil(minSize / Math.min(box.width, box.height))), 8);
          const shot: any = await withTimeout(
            Promise.resolve(session.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale }, captureBeyondViewport: true })),
            15_000,
            "The capture timed out",
          );
          return {
            content: [
              { type: "text", text: `${label}: captured from the page, ${Math.round(box.width)}x${Math.round(box.height)} px${scale > 1 ? ` shown at ${scale}x` : ""}` },
              { type: "image", data: String(shot.data), mimeType: "image/png" },
            ],
          };
        }
        url = el.src;
      }
      let res: Awaited<ReturnType<typeof fetchResource>>;
      try {
        res = await fetchResource(session, url, { signal: ctx.signal });
      } catch (e) {
        throw browserError("nav_failed", `Could not load ${url}: ${(e as Error).message}`);
      }
      if (!res.mime.startsWith("image/")) throw browserError("invalid_args", `${url} is not an image (${res.mime}, ${kb(res.bytes.length)}).`);
      const png = await toPng(session, res.bytes, minSize, 1600);
      if ("error" in png) throw browserError("invalid_args", `Could not decode ${url} (${res.mime}): ${png.error}`);
      return {
        content: [
          { type: "text", text: `${label === url ? fileNameFor(url, res.mime) : label}: ${res.mime}, ${kb(res.bytes.length)}, shown as PNG ${png.w}x${png.h} -> ${url}` },
          { type: "image", data: png.data, mimeType: "image/png" },
        ],
      };
    },
  });
}
