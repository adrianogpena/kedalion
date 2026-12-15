/** Image and SVG preview (explorer.md L230): fitted and never enlarged, click toggles fit and 100%, wheel and +/- zoom, 0 fits, drag pans. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerViewerStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 40;
/** Pointer travel in px below which a press is a click, not a pan. */
const SLOP = 4;

const NAMESPACES: Record<string, string> = {
  inkscape: "http://www.inkscape.org/namespaces/inkscape",
  sodipodi: "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd",
  xlink: "http://www.w3.org/1999/xlink",
  dc: "http://purl.org/dc/elements/1.1/",
  cc: "http://creativecommons.org/ns#",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
};

/** Declares the well-known prefixes a file uses without declaring them, so the strict XML parser of `<img>` accepts it. */
export function declareNamespaces(source: string): string {
  const root = /<svg[^>]*>/.exec(source);
  if (!root) return source;
  const missing = Object.keys(NAMESPACES).filter((p) => !root[0].includes(`xmlns:${p}=`) && (source.includes(`<${p}:`) || source.includes(` ${p}:`)));
  if (!missing.length) return source;
  return source.replace("<svg", `<svg${missing.map((p) => ` xmlns:${p}="${NAMESPACES[p]}"`).join("")}`);
}

export const imageViewer: Viewer = async (ctx) => {
  const repaired = ctx.text === undefined ? undefined : declareNamespaces(ctx.text);
  // The file as it is on disk, unless the draft differs or needs the repair.
  const blob = repaired !== undefined && (ctx.dirty || repaired !== ctx.text) ? new Blob([repaired], { type: "image/svg+xml" }) : await ctx.raw();
  if (ctx.signal.aborted) return;
  const url = URL.createObjectURL(blob);
  const { host } = ctx;
  render(host, html`<div class="nc-fv-media ex-image" tabindex="0" role="group" aria-label="${S.imageLabel(ctx.name)}" data-fit="true"><img src="${url}" alt="${ctx.name}" draggable="false"></div>`);
  const stage = host.querySelector<HTMLElement>(".ex-image")!;
  const img = stage.querySelector("img")!;
  let fit = true;
  let zoom = 1;
  let x = 0;
  let y = 0;
  let press: { x: number; y: number; moved: boolean } | undefined;

  function draw(): void {
    stage.dataset.fit = String(fit);
    img.style.transform = fit ? "" : `translate(${x}px,${y}px) scale(${zoom})`;
    const { naturalWidth: w, naturalHeight: h } = img;
    // An SVG without a size of its own takes the size of the view.
    img.toggleAttribute("data-unsized", img.complete && !w);
    const percent = fit ? S.fit : `${Math.round(zoom * 100)}%`;
    ctx.status(...(w && h ? [S.imageInfo(w, h), percent] : [percent]));
  }
  function reset(toFit: boolean): void {
    fit = toFit;
    zoom = 1;
    x = y = 0;
    draw();
  }
  /** `cx`, `cy`: the point that stays put, from the centre of the view. */
  function zoomBy(factor: number, cx = 0, cy = 0): void {
    const from = fit ? (img.naturalWidth && img.clientWidth ? img.clientWidth / img.naturalWidth : 1) : zoom;
    if (fit) x = y = 0;
    fit = false;
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, from * factor));
    x = cx - (cx - x) * (zoom / from);
    y = cy - (cy - y) * (zoom / from);
    draw();
  }
  function release(): void {
    press = undefined;
    delete stage.dataset.pan;
  }

  img.addEventListener("load", draw);
  img.addEventListener("error", () => render(host, html`<div class="ex-center"><p>${S.imageError}</p></div>`));
  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
    },
    { passive: false },
  );
  stage.addEventListener("pointerdown", (e) => {
    press = { x: e.clientX, y: e.clientY, moved: false };
    stage.setPointerCapture?.(e.pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    if (!press) return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (!press.moved && Math.abs(dx) <= SLOP && Math.abs(dy) <= SLOP) return;
    press = { x: e.clientX, y: e.clientY, moved: true };
    if (fit) return;
    stage.dataset.pan = "";
    x += dx;
    y += dy;
    draw();
  });
  stage.addEventListener("pointerup", () => {
    if (press && !press.moved) reset(!fit);
    release();
  });
  stage.addEventListener("pointercancel", release);
  stage.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-") zoomBy(1 / 1.25);
    else if (e.key === "0") reset(true);
    else return;
    e.preventDefault();
  });
  draw();
  return { focus: () => stage.focus(), destroy: () => URL.revokeObjectURL(url) };
};
