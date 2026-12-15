/**
 * The preview of an HTML file in a sandboxed frame (explorer.md, Viewers). A view ticket serves the saved file, so its scripts
 * and relative files work; an unsaved draft, or a missing ticket, shows the text with scripts blocked. Never `allow-same-origin`.
 */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerPreviewStrings as previewStrings } from "@kedalion/strings";
import type { Viewer } from "./frame";

const S = previewStrings.html;

export const htmlViewer: Viewer = async (ctx) => {
  let url: string | undefined;
  if (!ctx.dirty) {
    try {
      url = (await ctx.state.deps.call("files.viewTicket", { root: ctx.ref.project, path: ctx.ref.path })).url;
    } catch {
      url = undefined;
    }
    if (ctx.signal.aborted) return;
  }
  const frame = ctx.host.ownerDocument.createElement("iframe");
  frame.className = "ex-html";
  frame.title = ctx.name;
  // Set before the source, or the first load is not sandboxed.
  frame.setAttribute("sandbox", url ? "allow-scripts" : "");
  if (url) frame.src = url;
  else frame.srcdoc = ctx.text ?? "";
  if (!url) {
    render(ctx.host, html`<div class="ex-banners">${bannerHtml({ key: "html", tone: "info", title: "", text: ctx.dirty ? S.unsaved : S.noTicket })}</div>`);
  }
  ctx.host.append(frame);
  return { focus: () => frame.focus(), destroy: () => frame.remove() };
};
