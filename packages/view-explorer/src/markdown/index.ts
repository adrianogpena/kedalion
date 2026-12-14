/**
 * The Markdown file tab (explorer.md L236-245): the rendered view, or the rich editor that fills the
 * `rich` seam, beside the source editor, with the outline rail. The host routes Markdown files here
 * from `FileTabOptions.source`.
 */
import { setBanners } from "@kedalion/nocturne/banner.js";
import { html } from "@kedalion/nocturne/escaping.js";
import { renderMarkdown } from "../../../editor/src/markdown";
import { effect } from "../../../ui/src/core/signal";
import type { MenuEntry } from "../actions/menu";
import { baseName } from "../actions/paths";
import { type Association, kindOf } from "../model/kinds";
import type { TabView } from "../panes";
import { fetchRaw } from "../state/raw";
import { markdownStrings as S } from "../strings/markdown";
import { textStrings as T } from "../strings/text";
import type { ExplorerState, FileRef, Route, Tab, TextBuffer } from "../types";
import { imageMark, loadImages } from "./images";
import { createOutline, type OutlineHeading } from "./outline";
import { linkPath, resolveProjectPath } from "./paths";
import "./markdown.css";

export type { OutlineHeading } from "./outline";

export interface RichContext {
  state: ExplorerState;
  tabId: string;
  /** The editor writes with `edit` and follows `revision`. */
  buffer: TextBuffer;
  /** Its empty box inside the scroll area. */
  host: HTMLElement;
  /** For its formatting buttons. */
  toolbar: HTMLElement;
  readOnly: boolean;
  /** A relative link (opens the project file) or an `http(s)` one (link router). */
  follow(href: string): void;
  /** An image by its decoded path as written in the file. */
  loadImage(path: string): Promise<Blob>;
  /** The headings changed: the outline reads them again. */
  changed(): void;
}
export interface RichHandle {
  headings(): OutlineHeading[];
  focus?(): void;
  /** A command without its `explorer.markdown.` prefix, or `find`. */
  command?(name: string): void;
  destroy(): void;
}
export type RichEditor = (ctx: RichContext) => RichHandle;

export interface MarkdownTabOptions {
  /** The source mode (`mountTextTab`). */
  source(tab: Tab<Route>, host: HTMLElement): TabView;
  /** Without it, `rich` mode is the rendered view. */
  rich?: RichEditor;
  /** Reached through a link outside the project: read-only. */
  isExternal?(ref: FileRef): boolean;
  raw?: typeof fetchRaw;
}

export interface MarkdownTabView extends TabView {
  /** `zoomFit` and the rich editor's commands. */
  command(name: string): void;
  /** Opens the rich editor's find box; false when it is not on screen. */
  find(): boolean;
}

type Mode = "rich" | "source";

export const MIN_ZOOM = 50;
export const MAX_ZOOM = 200;
const ZOOM_STEP = 10;

const readingWidth = (value: unknown): string =>
  value === "comfortable" ? "80ch" : value === "full" ? "100%" : typeof value === "number" ? `${value}ch` : typeof value === "string" ? value : "70%";

export function mountMarkdownTab(state: ExplorerState, host: HTMLElement, tab: Tab<Route>, opts: MarkdownTabOptions): MarkdownTabView {
  const { route, id: tabId } = tab;
  if (route.kind !== "file") throw new Error(`Not a file tab: ${route.kind}`);
  const { buffers, deps, ui, workspace } = state;
  const buffer = buffers.open({ project: route.project, path: route.path }, tabId);
  const file = (): FileRef => buffer.ref.get() ?? { project: route.project, path: route.path };

  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-view ex-mdview";
  root.innerHTML = String(html`<div class="nc-fv-bar" role="toolbar" aria-label="${S.view}"><fieldset class="nc-seg" aria-label="${S.mode}">${(["rich", "source"] as const).map(
    (m) => html`<label><input type="radio" name="ex-md-${tabId}" value="${m}">${m === "source" ? S.source : opts.rich ? S.rich : S.rendered}</label>`,
  )}</fieldset><span class="ex-mdbar"></span><span class="nc-fv-grow"></span><span class="ex-mdzoom"><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-zoom="-1" aria-label="${S.zoomOut}">−</button><output class="nc-fv-zoom"></output><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-zoom="1" aria-label="${S.zoomIn}">+</button></span></div><div class="ex-view-src" hidden></div><div class="ex-banners"></div><div class="ex-md"><div class="ex-mdscroll" tabindex="0"><p class="ex-view-wait">${S.loading}</p><div class="ex-prose"></div></div></div>`);
  host.append(root);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const formatting = $(".ex-mdbar");
  const zoomBox = $(".ex-mdzoom");
  const src = $(".ex-view-src");
  const body = $(".ex-md");
  const scroll = $(".ex-mdscroll");
  const banners = $(".ex-banners");
  const wait = $(".ex-view-wait");
  const prose = $(".ex-prose");
  const outline = createOutline(scroll);
  body.append(outline.el);

  let source: TabView | undefined;
  let rich: RichHandle | undefined;
  let rendered: ReturnType<typeof renderMarkdown> | undefined;
  /** What the rendered box holds, so an unrelated signal does not render again. */
  let drawn: string | undefined;
  let headings: OutlineHeading[] = [];
  let visible = false;
  /** A hidden scroll box forgets its position. */
  let top = 0;
  let zoom = 100;
  let showToc = true;
  let mermaid = true;
  let abort = new AbortController();
  let revoke = () => {};

  const mode = (): Mode => ui.state.get().markdownMode[tabId] ?? (deps.setting<Mode | undefined>("explorer.markdown.defaultMode") === "source" ? "source" : "rich");
  const setMode = (next: Mode): void => {
    ui.patch({ markdownMode: { ...ui.state.get().markdownMode, [tabId]: next } });
    draw();
    focus();
  };

  const loadImage = (path: string): Promise<Blob> => {
    const ref = file();
    const target = resolveProjectPath(ref.path, path);
    if (!target) return Promise.reject(new Error(S.leavesProject));
    return (opts.raw ?? fetchRaw)({ project: ref.project, path: target }, { signal: abort.signal });
  };

  function follow(href: string): void {
    // The window-wide link router takes it from here.
    if (/^https?:/i.test(href.trim())) return void window.open(href.trim());
    const ref = file();
    const target = resolveProjectPath(ref.path, linkPath(href));
    if (!target) return deps.notify.notice(S.leavesProject);
    workspace.openFile({ project: ref.project, path: target }, { preview: false });
  }

  function drawOutline(): void {
    outline.el.hidden = !showToc || !headings.length;
    outline.set(headings);
  }

  function clear(): void {
    abort.abort();
    abort = new AbortController();
    revoke();
    rich?.destroy();
    rich = undefined;
    rendered?.destroy();
    rendered = undefined;
    drawn = undefined;
    headings = [];
    prose.replaceChildren();
    formatting.replaceChildren();
    drawOutline();
  }

  function drawRendered(): void {
    const text = buffer.text.get();
    const key = `${mermaid}\n${file().path}\n${text}`;
    if (key === drawn) return;
    const at = scroll.scrollTop;
    clear();
    drawn = key;
    rendered = renderMarkdown(prose, { text, rawUrl: imageMark, onLink: follow, mermaid, blockedLabel: S.imageBlocked });
    revoke = loadImages(prose, loadImage);
    const els = prose.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6");
    headings = rendered.headings.map((h, i) => ({ ...h, el: els[i]! }));
    drawOutline();
    scroll.scrollTop = at;
  }

  function drawRich(): void {
    const readOnly = !!buffer.meta.get()?.truncated || !!opts.isExternal?.(file());
    const key = `rich:${readOnly}`;
    if (key === drawn) return;
    clear();
    drawn = key;
    const changed = () => {
      headings = rich?.headings() ?? [];
      drawOutline();
    };
    rich = opts.rich!({ state, tabId, buffer, host: prose, toolbar: formatting, readOnly, follow, loadImage, changed });
    changed();
  }

  /** The conflicts of the source editor, for the rendered and rich views. */
  function drawBanners(hidden: boolean): void {
    banners.hidden = hidden;
    const reload = { id: "reload", label: T.reload };
    const all = {
      stale: { title: T.staleTitle, text: T.stale, actions: [reload, { id: "overwrite", label: T.overwrite }] },
      changed: { title: T.changedTitle, text: T.changed, actions: [reload] },
      deleted: { title: T.deletedTitle, text: T.deleted, icon: "trash", actions: [{ id: "recreate", label: T.save }] },
      readOnly: { title: T.lockedTitle, text: T.locked, actions: [{ id: "unlock", label: T.unlock }] },
    };
    const banner = buffer.banner.get();
    const error = buffer.status.get() === "ready" ? buffer.error.get() : undefined;
    setBanners(
      banners,
      [banner && { key: banner, tone: "warn", ...all[banner] }, error && { key: "error", tone: "crit", title: T.saveFailed, text: error.text }],
      (id: string) => void act(id),
    );
  }

  async function act(id: string): Promise<void> {
    if (id === "reload") await buffer.reload();
    else if (id === "unlock") await buffer.save({ unlock: true });
    else if (id === "overwrite") {
      if ((await deps.ask.confirm({ title: T.overwriteTitle, message: T.overwriteBody, ok: T.overwrite, danger: true })).ok) await buffer.save({ overwrite: true });
    } else if (id === "recreate") {
      const answer = await deps.ask.confirm({ title: T.recreateTitle(baseName(file().path)), message: T.recreateBody, ok: T.save });
      if (answer.ok) await buffer.save({ recreate: true });
    }
  }

  function draw(): void {
    const status = buffer.status.get();
    const current = mode();
    // The source editor also shows the load error and the binary message.
    const inSource = current === "source" || status === "binary" || status === "error";
    for (const radio of root.querySelectorAll<HTMLInputElement>(".nc-seg input")) radio.checked = radio.value === current;
    src.hidden = !inSource;
    body.hidden = inSource;
    zoomBox.hidden = inSource;
    formatting.hidden = inSource;
    drawBanners(inSource);
    if (inSource) {
      if (!source) {
        source = opts.source({ ...tab, route: { kind: "file", ...file() } }, src);
        source.shown?.(visible);
      }
      return;
    }
    wait.hidden = status === "ready";
    if (status !== "ready") return clear();
    if (opts.rich) drawRich();
    else drawRendered();
  }

  function setZoom(next: number): void {
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    root.style.setProperty("--ex-zoom", String(zoom / 100));
    $("output").textContent = S.zoom(zoom);
    outline.spy();
  }

  function focus(): void {
    if (!src.hidden) source?.focus?.();
    else if (rich?.focus) rich.focus();
    else scroll.focus();
  }

  root.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.name === `ex-md-${tabId}`) setMode(el.value as Mode);
  });
  root.addEventListener("click", (e) => {
    const step = (e.target as Element).closest<HTMLElement>("button[data-zoom]")?.dataset.zoom;
    if (step) setZoom(zoom + Number(step) * ZOOM_STEP);
  });
  // A relative link is same-origin for the link router, and a middle click would open the app in a new window.
  prose.addEventListener("auxclick", (e) => {
    if ((e.target as Element).closest('a[data-md-link="file"]')) e.preventDefault();
  });
  // Capture: the source editor has its own bindings for these.
  root.addEventListener(
    "keydown",
    (e) => {
      if (!e.ctrlKey || e.metaKey) return;
      if (e.shiftKey && !e.altKey && e.code === "KeyV") setMode(mode() === "source" ? "rich" : "source");
      else if (e.altKey && e.code === "Equal" && src.hidden) setZoom(zoom + ZOOM_STEP);
      else if (e.altKey && e.code === "Minus" && src.hidden) setZoom(zoom - ZOOM_STEP);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  scroll.addEventListener("scroll", () => (top = scroll.scrollTop), { passive: true });
  setZoom(zoom);

  const offs = [
    effect(() => {
      showToc = deps.setting<boolean | undefined>("explorer.markdown.toc") !== false;
      mermaid = deps.setting<boolean | undefined>("explorer.markdown.mermaid") !== false;
      root.style.setProperty("--ex-reading", readingWidth(deps.setting("explorer.markdown.readingWidth")));
    }),
    effect(() => {
      deps.setting("explorer.markdown.toc");
      deps.setting("explorer.markdown.mermaid");
      queueMicrotask(() => {
        if (!root.isConnected) return;
        drawOutline();
        draw();
      });
    }),
    ...[buffer.status, buffer.text, buffer.ref, buffer.meta, buffer.banner, buffer.error].map((s) => (s.subscribe as (fn: () => void) => () => void)(draw)),
  ];
  draw();

  return {
    shown(next) {
      visible = next;
      source?.shown?.(next);
      if (!next) return;
      scroll.scrollTop = top;
      outline.spy();
    },
    focus,
    command(name) {
      if (name === "zoomFit") root.style.setProperty("--ex-reading", root.style.getPropertyValue("--ex-reading") === "100%" ? readingWidth(deps.setting("explorer.markdown.readingWidth")) : "100%");
      else if (src.hidden) rich?.command?.(name);
    },
    find() {
      if (!src.hidden || !rich?.command) return false;
      rich.command("find");
      return true;
    },
    menu: (): MenuEntry[] => [
      ...(source?.menu?.() ?? [{ label: S.reload, run: () => void buffer.reload() }]),
      ...(src.hidden ? [{ label: S.zoomReset, hint: S.zoom(100), disabled: zoom === 100, run: () => setZoom(100) }] : []),
    ],
    update(next) {
      const to = next.route;
      if (to.kind !== "file" || kindOf(baseName(to.path), deps.setting<Association[] | undefined>("explorer.fileAssociations")) !== "markdown") return false;
      const at = buffers.of(tabId) === buffer ? buffer.ref.get() : undefined;
      if (!at || at.project !== to.project || at.path !== to.path) return false;
      source?.update?.(next);
      draw();
      return true;
    },
    destroy() {
      for (const off of offs) off();
      clear();
      source?.destroy();
      root.remove();
    },
  };
}
