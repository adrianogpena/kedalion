/** `PanesOptions.content` for the `file` route (explorer.md L214-219): picks the viewer by `kindOf`, with preview-first, the Edit/Preview toggle, loading, error and too-large states. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { RpcError } from "../../../ui/src/core/rpc";
import { OPENABLE } from "../actions/menu";
import { baseName } from "../actions/paths";
import { type Association, type FileKind, hasToggle, kindOf, previewFirst } from "../model/kinds";
import type { TabView } from "../panes";
import { fetchRaw } from "../state/raw";
import { explorerViewerStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Route, Tab } from "../types";
import { fontViewer } from "./font";
import { hexViewer } from "./hex";
import { imageViewer } from "./image";
import { mediaViewer } from "./media";
import "../text/text.css";
import "./viewers.css";

export interface ViewerContext {
  state: ExplorerState;
  tabId: string;
  ref: FileRef;
  name: string;
  kind: FileKind;
  /** The viewer's own empty box. */
  host: HTMLElement;
  /** Previews with an Edit mode only: the draft, and whether it differs from the disk. */
  text?: string;
  dirty?: boolean;
  /** The file's bytes; `limit` gives only the first ones. */
  raw(limit?: number): Promise<Blob>;
  /** The status bar under the viewer; no items hides it. */
  status(...items: string[]): void;
  signal: AbortSignal;
}
export interface ViewerHandle {
  focus?(): void;
  destroy(): void;
}
/** Draws into `ctx.host`; a rejection shows the error state with Retry. */
export type Viewer = (ctx: ViewerContext) => Promise<ViewerHandle | void>;

const BUILT_IN: Partial<Record<FileKind, Viewer>> = {
  image: imageViewer,
  svg: imageViewer,
  audio: mediaViewer,
  video: mediaViewer,
  font: fontViewer,
  hex: hexViewer,
};

export interface FileTabOptions {
  /** The editor of a text file (`mountTextTab`), also used for kinds without a viewer. */
  source(tab: Tab<Route>, host: HTMLElement): TabView;
  /** Added to the built-in viewers. For a kind with the toggle (`hasToggle`) this is its preview. */
  viewers?: Partial<Record<FileKind, Viewer>>;
  raw?: typeof fetchRaw;
}

export function mountFileTab(state: ExplorerState, host: HTMLElement, tab: Tab<Route>, opts: FileTabOptions): TabView {
  const { route, id: tabId } = tab;
  if (route.kind !== "file") throw new Error(`Not a file tab: ${route.kind}`);
  const { buffers, deps, changes } = state;
  let ref: FileRef = { project: route.project, path: route.path };
  const associations = () => deps.setting<Association[] | undefined>("explorer.fileAssociations");
  const kind = kindOf(baseName(ref.path), associations());
  const viewers = { ...BUILT_IN, ...opts.viewers };
  const viewer = viewers[kind];
  const toggle = !!viewer && hasToggle(kind);
  /** Binary viewers read bytes themselves and hold no buffer. */
  const buffer = viewer && !toggle ? undefined : buffers.open(ref, tabId);
  let mode: "edit" | "preview" = toggle && previewFirst(kind) ? "preview" : "edit";

  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-view";
  root.innerHTML = String(html`<div class="ex-toolbar" role="toolbar" hidden><fieldset class="nc-seg" aria-label="${S.view}">${(["edit", "preview"] as const).map(
    (m) => html`<label><input type="radio" name="ex-view-${tabId}" value="${m}">${m === "edit" ? S.edit : S.preview}</label>`,
  )}</fieldset></div><div class="ex-view-src" hidden></div><div class="ex-view-pre"></div><div class="nc-ed-status" hidden></div>`);
  host.append(root);
  const $ = (selector: string) => root.querySelector<HTMLElement>(`:scope > ${selector}`)!;
  const toolbar = $(".ex-toolbar");
  const src = $(".ex-view-src");
  const pre = $(".ex-view-pre");
  const statusBar = $(".nc-ed-status");

  let source: TabView | undefined;
  let visible = false;
  let running: { abort: AbortController; handle?: ViewerHandle } | undefined;
  /** What the preview box holds, so an unrelated signal does not load it again. */
  let drawn: string | undefined;
  let destroyed = false;

  function setStatus(...items: string[]): void {
    statusBar.hidden = !items.length;
    render(statusBar, html`${items.map((item) => html`<span>${item}</span>`)}`);
  }

  function cancel(): void {
    running?.abort.abort();
    running?.handle?.destroy();
    running = undefined;
    drawn = undefined;
    pre.replaceChildren();
    setStatus();
  }

  function message(text: string, retry?: () => void, openDefault?: boolean): void {
    const box = doc.createElement("div");
    box.className = "ex-center";
    render(
      box,
      html`<p>${text}</p>${retry ? html`<button type="button" class="nc-btn" data-size="sm" data-act="retry">${S.retry}</button>` : ""}${
        openDefault ? html`<button type="button" class="nc-btn" data-size="sm" data-act="open">${S.openDefault}</button>` : ""
      }`,
    );
    box.addEventListener("click", (e) => {
      const act = (e.target as Element).closest<HTMLElement>("button[data-act]")?.dataset.act;
      if (act === "retry") retry!();
      else if (act === "open") void deps.call("files.open", { root: ref.project, path: ref.path }).catch((err: Error) => deps.notify.notice(err.message));
    });
    pre.replaceChildren(box);
  }

  function run(load: Viewer, loadKind: FileKind, extra: { text?: string; dirty?: boolean; fallback?: boolean } = {}): void {
    cancel();
    const abort = new AbortController();
    const current: NonNullable<typeof running> = { abort };
    running = current;
    const wait = doc.createElement("p");
    wait.className = "ex-view-wait";
    wait.textContent = S.loading;
    const box = doc.createElement("div");
    box.className = "ex-view-body";
    pre.append(wait, box);
    const at = ref;
    const ctx: ViewerContext = {
      state,
      tabId,
      ref: at,
      name: baseName(at.path),
      kind: loadKind,
      host: box,
      text: extra.text,
      dirty: extra.dirty,
      raw: (limit) => (opts.raw ?? fetchRaw)(at, { limit, signal: abort.signal }),
      status: (...items) => {
        if (!abort.signal.aborted) setStatus(...items);
      },
      signal: abort.signal,
    };
    load(ctx).then(
      (handle) => {
        if (abort.signal.aborted) return handle?.destroy();
        current.handle = handle || undefined;
        wait.remove();
      },
      (e: Error) => {
        if (abort.signal.aborted) return;
        if (extra.fallback) return message(S.binary);
        const tooLarge = e instanceof RpcError && e.code === "fileTooLarge";
        const extension = at.path.slice(at.path.lastIndexOf(".") + 1).toLowerCase();
        message(e.message, () => run(load, loadKind, extra), tooLarge && OPENABLE.has(extension));
      },
    );
  }

  function draw(): void {
    if (destroyed) return;
    const status = buffer?.status.get();
    const what = !buffer ? "viewer" : status === "binary" ? "hex" : mode;
    toolbar.hidden = !toggle || status === "binary";
    for (const radio of toolbar.querySelectorAll("input")) radio.checked = radio.value === mode;
    src.hidden = what !== "edit";
    pre.hidden = what === "edit";
    if (what === "edit") {
      cancel();
      if (!source) {
        source = opts.source(tab, src);
        source.shown?.(visible);
      }
      return;
    }
    if (what === "preview" && status !== "ready") {
      cancel();
      if (status === "error") message(buffer!.error.get()?.text ?? S.loadFailed, () => void buffer!.reload());
      else message(S.loading);
      return;
    }
    const text = what === "preview" ? buffer!.text.get() : undefined;
    const key = `${what}:${ref.path}:${text ?? ""}`;
    if (key === drawn) return;
    if (what === "preview") run(viewer!, kind, { text, dirty: buffer!.dirty.get() });
    else if (what === "hex") run(viewers.hex!, "hex", { fallback: true });
    else run(viewer!, kind);
    drawn = key;
  }

  toolbar.addEventListener("change", (e) => {
    mode = (e.target as HTMLInputElement).value === "preview" ? "preview" : "edit";
    draw();
    if (mode === "edit") source?.focus?.();
  });

  const offs: (() => void)[] = [
    // Editors follow the disk through their buffer and the log viewer by polling; other bytes are read again here.
    changes.on((event) => {
      if (kind === "log" && viewer) return;
      if (event.project !== ref.project || (buffer && buffer.status.get() !== "binary")) return;
      if (!event.reload && !event.changes.some((c) => c.path === ref.path)) return;
      drawn = undefined;
      draw();
    }),
  ];
  if (buffer) offs.push(...[buffer.status, buffer.text].map((s) => (s.subscribe as (fn: () => void) => () => void)(draw)));
  draw();

  return {
    shown(next) {
      visible = next;
      source?.shown?.(next);
    },
    focus() {
      if (!src.hidden) source?.focus?.();
      else if (running?.handle?.focus) running.handle.focus();
      else pre.querySelector<HTMLElement>("button")?.focus();
    },
    menu: () => source?.menu?.() ?? [],
    update(next) {
      const to = next.route;
      if (to.kind !== "file" || kindOf(baseName(to.path), associations()) !== kind) return false;
      // A buffer follows a rename or save-as; bytes of another file need a new view.
      const at = buffer ? (buffers.of(tabId) === buffer ? buffer.ref.get() : undefined) : ref;
      if (!at || at.project !== to.project || at.path !== to.path) return false;
      ref = { project: to.project, path: to.path };
      if (buffer) draw();
      return true;
    },
    destroy() {
      destroyed = true;
      for (const off of offs) off();
      cancel();
      source?.destroy();
      root.remove();
    },
  };
}
