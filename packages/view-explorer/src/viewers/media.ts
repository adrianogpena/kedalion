/** Audio and video: native controls on a blob URL, no autoplay. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerViewerStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const mediaViewer: Viewer = async (ctx) => {
  const blob = await ctx.raw();
  if (ctx.signal.aborted) return;
  const url = URL.createObjectURL(blob);
  render(
    ctx.host,
    html`<div class="ex-banners"></div><div class="ex-media">${
      ctx.kind === "video" ? html`<video src="${url}" controls preload="metadata"></video>` : html`<audio src="${url}" controls preload="metadata"></audio>`
    }</div>`,
  );
  const player = ctx.host.querySelector<HTMLMediaElement>("video, audio")!;
  player.addEventListener("error", () => render(ctx.host.querySelector<HTMLElement>(".ex-banners")!, bannerHtml({ key: "media", tone: "crit", title: S.mediaError })));
  return {
    focus: () => player.focus(),
    destroy() {
      player.pause?.();
      URL.revokeObjectURL(url);
    },
  };
};
