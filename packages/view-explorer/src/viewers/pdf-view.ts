/** PDF preview (explorer.md L231): a column of canvas pages drawn near the view, page box, zoom and optional-content layers. */
import "./viewers.css";
import { html, render } from "@kedalion/nocturne/escaping.js";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist/types/src/display/api";
import { explorerPdfStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
const BUTTON_STEP = 1.25;
const WHEEL_STEP = 1.1;

export type PdfLib = Pick<typeof import("./pdf-load"), "getDocument">;

type Config = Awaited<ReturnType<PDFDocumentProxy["getOptionalContentConfig"]>>;

interface Page {
  box: HTMLElement;
  width: number;
  height: number;
  near: boolean;
  /** Scale and layer state of the canvas in the box, or of the one being drawn. */
  drawn?: string;
  task?: RenderTask;
}

const clamp = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const banner = (text: string) => html`<div class="nc-banner nc-tone-crit" role="alert"><div class="nc-banner-text">${text}</div></div>`;

export function createPdfViewer(load: () => Promise<PdfLib> = () => import("./pdf-load")): Viewer {
  return async (ctx) => {
    const [lib, blob] = await Promise.all([load(), ctx.raw()]);
    const data = new Uint8Array(await blob.arrayBuffer());
    if (ctx.signal.aborted) return;
    const { host } = ctx;
    const doc = host.ownerDocument;
    // The CSP has no 'unsafe-eval'.
    const task = lib.getDocument({ data, isEvalSupported: false });
    let pdf: PDFDocumentProxy;
    let config: Config;
    let sizes: { width: number; height: number }[];
    try {
      pdf = await task.promise;
      config = await pdf.getOptionalContentConfig();
      sizes = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => (await pdf.getPage(i + 1)).getViewport({ scale: 1 })));
    } catch (e) {
      void task.destroy();
      if (!ctx.signal.aborted) render(host, html`<div class="ex-banners">${banner(S.broken(reasonOf(e)))}</div>`);
      return;
    }
    if (ctx.signal.aborted) return void task.destroy();

    const layers = Object.entries((config.getGroups() ?? {}) as Record<string, { name?: string; visible: boolean }>);
    render(
      host,
      html`<div class="ex-strip ex-pdf-bar"><label>${S.page} <input class="nc-input ex-pdf-page" value="1" inputmode="numeric" aria-label="${S.goTo}"></label><span>${S.of(sizes.length)}</span><button type="button" class="nc-btn" data-size="sm" data-act="out" aria-label="${S.zoomOut}">−</button><span class="ex-pdf-zoom"></span><button type="button" class="nc-btn" data-size="sm" data-act="in" aria-label="${S.zoomIn}">+</button><button type="button" class="nc-btn" data-size="sm" data-act="fit" aria-pressed="true">${S.fit}</button>${
        layers.length ? html`<button type="button" class="nc-btn" data-size="sm" data-act="layers" aria-pressed="false">${S.layers(layers.length)}</button>` : ""
      }</div><div class="ex-banners" hidden></div><div class="ex-pdf-main"><div class="nc-fv-pdf ex-pdf" tabindex="0">${sizes.map(
        (_, i) => html`<div class="nc-fv-page ex-pdf-box" data-page="${i + 1}"></div>`,
      )}</div><div class="ex-pdf-layers" hidden>${layers.map(
        ([id, group]) => html`<label><input type="checkbox" data-layer="${id}"> ${group.name || id}</label>`,
      )}</div></div>`,
    );
    const $ = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
    const scroller = $(".ex-pdf");
    const input = $<HTMLInputElement>(".ex-pdf-page");
    const panel = $(".ex-pdf-layers");
    const errors = $(".ex-banners");
    const pages: Page[] = [...scroller.querySelectorAll<HTMLElement>(".ex-pdf-box")].map((box, i) => ({
      box,
      width: sizes[i]!.width,
      height: sizes[i]!.height,
      near: false,
    }));
    const widest = Math.max(1, ...pages.map((p) => p.width));

    let zoom: number | "fit" = "fit";
    let scale = 1;
    let current = 1;
    let version = 0;
    let closed = false;

    /** Index of the last page starting at or above `top`, -1 for none. */
    const lastAbove = (top: number) => pages.reduce((found, p, i) => (p.box.offsetTop <= top ? i : found), -1);

    function fitScale(): number {
      const style = doc.defaultView!.getComputedStyle(scroller);
      const space = scroller.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      return space > 0 ? clamp(space / widest) : 1;
    }

    function release(page: Page): void {
      page.task?.cancel();
      page.task = undefined;
      page.drawn = undefined;
      page.box.replaceChildren();
    }

    /** Draws into a new canvas and swaps it in when done, so a zoom keeps the old picture until then. */
    async function draw(page: Page): Promise<void> {
      const key = `${scale}:${version}`;
      if (closed || !page.near || page.drawn === key) return;
      page.task?.cancel();
      page.drawn = key;
      const number = Number(page.box.dataset.page);
      try {
        const source = await pdf.getPage(number);
        if (closed || page.drawn !== key) return;
        const viewport = source.getViewport({ scale });
        const ratio = doc.defaultView!.devicePixelRatio || 1;
        const canvas = doc.createElement("canvas");
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        page.task = source.render({
          canvasContext: canvas.getContext("2d")!,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
          optionalContentConfigPromise: Promise.resolve(config),
        });
        await page.task.promise;
        if (!closed && page.drawn === key) page.box.replaceChildren(canvas);
      } catch (e) {
        if (closed || page.drawn !== key || (e as Error).name === "RenderingCancelledException") return;
        errors.hidden = false;
        render(errors, banner(S.pageBroken(number, reasonOf(e))));
      }
    }

    /** Sizes the pages for the zoom; the page point `y` px below the top of the view stays there. */
    function layout(y = 0, x = scroller.clientWidth / 2): void {
      const next = zoom === "fit" ? fitScale() : zoom;
      const k = next / scale;
      const at = pages[Math.max(0, lastAbove(scroller.scrollTop + y))];
      const part = at && at.box.offsetHeight ? (scroller.scrollTop + y - at.box.offsetTop) / at.box.offsetHeight : undefined;
      const left = scroller.scrollLeft;
      scale = next;
      for (const page of pages) {
        page.box.style.inlineSize = `${Math.floor(page.width * scale)}px`;
        page.box.style.blockSize = `${Math.floor(page.height * scale)}px`;
      }
      if (part !== undefined) {
        scroller.scrollTop = at!.box.offsetTop + part * at!.box.offsetHeight - y;
        scroller.scrollLeft = (left + x) * k - x;
      }
      $(".ex-pdf-zoom").textContent = `${Math.round(scale * 100)}%`;
      $("[data-act=fit]").setAttribute("aria-pressed", String(zoom === "fit"));
      for (const page of pages) void draw(page);
    }

    function setZoom(next: number | "fit", y?: number, x?: number): void {
      zoom = next === "fit" ? next : clamp(next);
      layout(y, x);
    }

    function showPage(number: number): void {
      current = number;
      input.value = String(number);
    }

    function goTo(value: string): void {
      const number = Math.round(Number(value));
      if (!value.trim() || !Number.isFinite(number)) return showPage(current);
      const to = Math.min(pages.length, Math.max(1, number));
      showPage(to);
      scroller.scrollTop = pages[to - 1]!.box.offsetTop - pages[0]!.box.offsetTop;
    }

    host.addEventListener("click", (e) => {
      const button = (e.target as Element).closest<HTMLElement>("button[data-act]");
      const act = button?.dataset.act;
      if (act === "in") setZoom(scale * BUTTON_STEP);
      else if (act === "out") setZoom(scale / BUTTON_STEP);
      else if (act === "fit") setZoom("fit");
      else if (act === "layers") {
        panel.hidden = !panel.hidden;
        button!.setAttribute("aria-pressed", String(!panel.hidden));
      }
    });

    // Radio-button groups switch each other off, so the boxes are read back from the config.
    const readLayers = () => {
      for (const box of panel.querySelectorAll("input")) box.checked = !!(config.getGroup(box.dataset.layer!) as { visible: boolean }).visible;
    };
    readLayers();
    panel.addEventListener("change", (e) => {
      const box = e.target as HTMLInputElement;
      config.setVisibility(box.dataset.layer!, box.checked);
      readLayers();
      version++;
      for (const page of pages) void draw(page);
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") goTo(input.value);
    });
    input.addEventListener("focus", () => input.select());
    input.addEventListener("blur", () => showPage(current));

    scroller.addEventListener("scroll", () => {
      const line = scroller.scrollTop + pages[0]!.box.offsetTop + scroller.clientHeight / 3;
      const number = lastAbove(line) + 1;
      if (number && number !== current) showPage(number);
    });
    scroller.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const r = scroller.getBoundingClientRect();
        setZoom(scale * (e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP), e.clientY - r.top, e.clientX - r.left);
      },
      { passive: false },
    );

    const near = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = pages[Number((entry.target as HTMLElement).dataset.page) - 1]!;
          page.near = entry.isIntersecting;
          // Far pages free their bitmap; the box keeps its size.
          if (page.near) void draw(page);
          else release(page);
        }
      },
      { root: scroller, rootMargin: "100% 0px" },
    );
    let width = scroller.clientWidth;
    const resized = new ResizeObserver(() => {
      if (scroller.clientWidth === width) return;
      width = scroller.clientWidth;
      if (zoom === "fit" && width) layout();
    });
    layout();
    for (const page of pages) near.observe(page.box);
    resized.observe(scroller);

    return {
      focus: () => scroller.focus(),
      destroy() {
        closed = true;
        near.disconnect();
        resized.disconnect();
        for (const page of pages) release(page);
        void task.destroy();
      },
    };
  };
}

export const pdfViewer: Viewer = createPdfViewer();
