/** A text or untitled tab (explorer.md L197-212): banners, toolbar, editor, bottom slot and status bar. */
import { setBanners } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import type { Eol, TextEncodingId } from "../../../contract/src/explorer";
import { createEditor, type Editor, type EditorCursor } from "../../../editor/src/editor";
import { LANGUAGES, languageLabel, type LanguageId, resolveLanguage } from "../../../editor/src/languages";
import type { EditorOptions } from "../../../editor/src/options";
import { effect, signal } from "../../../ui/src/core/signal";
import type { MenuEntry } from "../actions/menu";
import { openMenu } from "../actions/menu-view";
import { baseName } from "../actions/paths";
import { type Association, languageFor } from "../model/kinds";
import { utf8Size } from "../model/save-text";
import type { TabView } from "../panes";
import { splitBox, type Pair } from "../sidebar/split";
import { explorerTextStrings as S } from "@kedalion/strings";
import type { BufferBanner, ExplorerState, FileRef, Route, Tab, TextBuffer } from "../types";
import type { ExtensionContext, TextFeature, TextFeatureHandle, TextFile } from "./seams";
import "./text.css";

export type { ExtensionContext, TextAction, TextContext, TextFeature, TextFeatureHandle, TextFile } from "./seams";

const SYNTAXES = ["text", "markdown", "sql", "curl", "json", "yaml", "xml", "html", "css", "javascript", "typescript", "shell", "properties", "python"];
const EXTENSIONS: Record<string, string> = { text: "txt", markdown: "md", javascript: "js", typescript: "ts", shell: "sh", python: "py" };
const ENCODINGS: [TextEncodingId, string][] = [
  ["utf8", "UTF-8"],
  ["utf8bom", "UTF-8 with BOM"],
  ["utf16le", "UTF-16 LE"],
  ["utf16be", "UTF-16 BE"],
  ["windows1252", "Windows-1252"],
];
const EOLS: Eol[] = ["CRLF", "LF", "CR"];
const OPTION_KEYS: (keyof EditorOptions)[] = [
  "tabSize",
  "insertSpaces",
  "wordWrap",
  "lineNumbers",
  "highlightActiveLine",
  "renderWhitespace",
  "bracketMatching",
  "autoCloseBrackets",
  "cursorStyle",
  "cursorBlink",
  "fontSize",
];

export interface TextTabOptions {
  features?: readonly TextFeature[];
  /** Stores a setting, for Wrap. */
  setSetting(key: string, value: unknown): void;
  /** Reached through a link outside the project: read-only. */
  isExternal?(ref: FileRef): boolean;
  /** Disk against the draft. Without it the banners offer no Compare. */
  compare?(ref: FileRef, draft: string): void;
}

export interface TextTabView extends TabView {
  editor(): Editor | undefined;
  /** Runs a feature's toolbar action by its id. */
  command(id: string): void;
}

const fmtSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const icon = (name: string) => html`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/** `PanesOptions.content` for the routes `file` (text) and `untitled`. */
export function mountTextTab(state: ExplorerState, host: HTMLElement, tab: Tab<Route>, opts: TextTabOptions): TextTabView {
  const { buffers, workspace, deps, ui } = state;
  const { route } = tab;
  if (route.kind !== "file" && route.kind !== "untitled") throw new Error(`Not a text tab: ${route.kind}`);
  const tabId = tab.id;
  const buffer: TextBuffer =
    route.kind === "file"
      ? buffers.open({ project: route.project, path: route.path }, tabId)
      : (buffers.of(tabId) ?? buffers.openUntitled(tabId, route));

  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-text";
  root.innerHTML = `<div class="ex-banners"></div><div class="ex-toolbar" role="toolbar" hidden></div><div class="ex-text-main"></div><div class="nc-ed-status"></div>`;
  host.append(root);
  const $ = (selector: string) => root.querySelector<HTMLElement>(`:scope > ${selector}`)!;
  const banners = $(".ex-banners");
  const toolbar = $(".ex-toolbar");
  const status = $(".nc-ed-status");

  const bottomOpen = signal<ReadonlySet<string>>(new Set());
  const split = splitBox($(".ex-text-main"), {
    vertical: true,
    min: [80, 80],
    defaults: [60, 40],
    label: S.panelResize,
    onSizes: (sizes) => ui.patch({ sqlSizes: sizes }),
  });
  const [main, bottom] = split.panes;
  const center = doc.createElement("div");
  center.className = "ex-center";
  const edHost = doc.createElement("div");
  edHost.className = "ex-ed";
  main.append(center, edHost);
  const drawSplit = () => split.set(ui.state.get().sqlSizes as Pair, bottomOpen.get().size ? undefined : 0);

  let editor: Editor | undefined;
  /** What the editor holds, so typing is not written back into it. */
  let held = "";
  let cursor: EditorCursor = { line: 1, col: 1, selected: 0, selections: 1 };
  let options: Partial<EditorOptions> = {};
  let language: string | undefined;
  let closeMenu = () => {};
  const mounted = new Map<TextFeature, { handle: TextFeatureHandle; el: HTMLElement }>();

  const external = () => {
    const ref = buffer.ref.get();
    return !!ref && !!opts.isExternal?.(ref);
  };
  const readOnly = () => !!buffer.meta.get()?.truncated || external();

  function file(): TextFile {
    const ref = buffer.ref.get();
    if (ref) {
      const name = baseName(ref.path);
      return { name, ref, language: resolveLanguage(languageFor(name, deps.setting<Association[] | undefined>("explorer.fileAssociations"), buffer.text.get())) };
    }
    const lang = buffer.untitled.get()?.lang ?? "text";
    return { name: `untitled.${EXTENSIONS[lang] ?? lang}`, language: resolveLanguage(lang) };
  }

  // --- commands -------------------------------------------------------------------------------

  async function save(): Promise<void> {
    if (readOnly()) return deps.notify.notice(S.isReadOnly);
    await buffer.save();
  }
  const toggleWrap = () => opts.setSetting("editor.wordWrap", deps.setting<boolean | undefined>("editor.wordWrap") === false);

  async function act(id: string): Promise<void> {
    const ref = buffer.ref.get();
    if (id === "reload") await buffer.reload();
    else if (id === "unlock") await buffer.save({ unlock: true });
    else if (id === "compare" && ref) opts.compare?.(ref, buffer.text.get());
    else if (id === "overwrite") {
      const answer = await deps.ask.confirm({ title: S.overwriteTitle, message: S.overwriteBody, ok: S.overwrite, danger: true });
      if (answer.ok) await buffer.save({ overwrite: true });
    } else if (id === "recreate") {
      const answer = await deps.ask.confirm({ title: S.recreateTitle(file().name), message: S.recreateBody, ok: S.save });
      if (answer.ok) await buffer.save({ recreate: true });
    }
  }

  // --- drawing --------------------------------------------------------------------------------

  function drawBanners(): void {
    const meta = buffer.meta.get();
    const error = buffer.status.get() === "ready" ? buffer.error.get() : undefined;
    const compare = opts.compare ? [{ id: "compare", label: S.compare }] : [];
    const reload = { id: "reload", label: S.reload };
    const conflicts: Record<BufferBanner, object> = {
      stale: { title: S.staleTitle, text: S.stale, actions: [reload, { id: "overwrite", label: S.overwrite }, ...compare] },
      changed: { title: S.changedTitle, text: S.changed, actions: [...compare, reload] },
      deleted: { title: S.deletedTitle, text: S.deleted, icon: "trash", actions: [{ id: "recreate", label: S.save }] },
      readOnly: { title: S.lockedTitle, text: S.locked, actions: [{ id: "unlock", label: S.unlock }] },
    };
    const banner = buffer.banner.get();
    setBanners(
      banners,
      [
        meta?.truncated && { key: "truncated", tone: "info", title: S.truncatedTitle, text: S.truncated },
        external() && { key: "external", tone: "info", icon: "lock", title: S.externalTitle, text: S.external },
        banner && { key: banner, tone: "warn", ...conflicts[banner] },
        error && { key: "error", tone: "crit", title: S.saveFailed, text: error.text },
      ],
      (id: string) => void act(id),
    );
  }

  let toolbarShown = "";
  function drawToolbar(): void {
    const scratch = buffer.untitled.get();
    const handles = [...mounted.values()].map((m) => m.handle);
    const actions = handles.flatMap((h) => h.actions?.() ?? []);
    const controls = handles.flatMap((h) => (h.controls ? [h.controls] : []));
    toolbar.hidden = !scratch && !actions.length && !controls.length;
    const view = html`${
      scratch
        ? html`<label class="nc-label" for="ex-syn-${tabId}">${S.syntax}</label><select class="nc-input" id="ex-syn-${tabId}">${SYNTAXES.map(
            (id) => html`<option value="${id}">${id}</option>`,
          )}</select><span class="ex-dim">${S.scratch}</span>`
        : ""
    }<span class="ex-grow"></span><span class="ex-controls"></span>${actions.map(
      (a) =>
        html`<button type="button" class="nc-btn" data-size="sm" data-variant="${a.primary ? "primary" : "quiet"}" data-act="${a.id}" title="${a.title ?? a.label}">${a.icon ? icon(a.icon) : ""}${a.label}</button>`,
    )}`;
    const markup = String(view);
    if (markup !== toolbarShown) {
      toolbarShown = markup;
      render(toolbar, view);
    }
    actions.forEach((a) => {
      const el = toolbar.querySelector<HTMLButtonElement>(`[data-act="${a.id}"]`)!;
      el.disabled = !!a.disabled;
      if (a.pressed === undefined) el.removeAttribute("aria-pressed");
      else el.setAttribute("aria-pressed", String(a.pressed));
    });
    const slot = toolbar.querySelector(".ex-controls")!;
    if (controls.length !== slot.children.length || controls.some((c, i) => slot.children[i] !== c)) slot.replaceChildren(...controls);
    const select = toolbar.querySelector("select#" + CSS.escape(`ex-syn-${tabId}`)) as HTMLSelectElement | null;
    if (select && scratch) select.value = scratch.lang;
  }

  function drawStatus(): void {
    const meta = buffer.meta.get();
    if (buffer.status.get() !== "ready" || !meta) return void render(status, html``);
    const size = buffer.dirty.get() ? utf8Size(buffer.text.get()) : meta.size;
    const locked = meta.readOnly || readOnly();
    render(
      status,
      html`<span data-s="pos">${S.position(cursor.line, cursor.col, cursor.selected)}</span>
        <button type="button" data-s="enc" title="${S.encoding}">${ENCODINGS.find(([id]) => id === meta.encoding)![1]}</button>
        <button type="button" data-s="eol" title="${S.eol}">${meta.eol}</button>
        <span data-s="size">${fmtSize(size)}</span><span class="nc-push"></span>
        <span data-s="lang">${language && LANGUAGES.some((l) => l.id === language) ? languageLabel(language as LanguageId) : S.plainText}</span>
        ${locked ? html`<span data-s="lock" role="img" aria-label="${S.readOnly}" title="${S.readOnly}">${icon("lock")}</span>` : ""}`,
    );
  }

  function takeLine(): void {
    if (!editor || buffer.status.get() !== "ready") return;
    const line = workspace.takeLine(tabId);
    if (line !== undefined) editor.reveal(line);
  }

  function createView(): Editor {
    held = buffer.text.get();
    return createEditor(edHost, {
      value: held,
      language,
      readOnly: readOnly(),
      options,
      context: { tabId, buffer } satisfies ExtensionContext,
      onChange(value) {
        held = value;
        buffer.edit(value);
      },
      onSave: () => void save(),
      onCursor(next) {
        cursor = next;
        drawStatus();
      },
    });
  }

  function unmountFeature(feature: TextFeature): void {
    const m = mounted.get(feature)!;
    mounted.delete(feature);
    m.handle.destroy();
    m.el.remove();
    openBottom(feature.id, false);
  }

  function openBottom(id: string, on: boolean): void {
    const next = new Set(bottomOpen.get());
    if (next.has(id) === on) return;
    if (on) next.add(id);
    else next.delete(id);
    bottomOpen.set(next);
    const feature = [...mounted].find(([f]) => f.id === id);
    if (feature) feature[1].el.hidden = !on;
    drawSplit();
  }

  function syncFeatures(current: TextFile): void {
    for (const feature of opts.features ?? []) {
      const wanted = !!editor && feature.matches(current);
      if (wanted === mounted.has(feature)) continue;
      if (!wanted) {
        unmountFeature(feature);
        continue;
      }
      const el = doc.createElement("div");
      el.className = "ex-bottom";
      el.dataset.feature = feature.id;
      el.hidden = true;
      bottom.append(el);
      // Set before `mount`, which may open the slot.
      const entry = { handle: { destroy() {} } as TextFeatureHandle, el };
      mounted.set(feature, entry);
      entry.handle = feature.mount({
        tabId,
        buffer,
        editor: editor!,
        bottom: { el, open: (on) => openBottom(feature.id, on) },
        refresh: () => drawToolbar(),
      });
    }
  }

  function draw(): void {
    const loaded = buffer.status.get();
    const current = file();
    center.hidden = loaded === "ready";
    edHost.hidden = loaded !== "ready";
    if (loaded === "loading") render(center, html`<p>${S.loading}</p>`);
    else if (loaded === "binary") render(center, html`<p>${S.binary}</p>`);
    else if (loaded === "error")
      render(center, html`<h2>${S.loadFailed}</h2><p>${buffer.error.get()?.text ?? ""}</p><button type="button" class="nc-btn" data-size="sm" data-act="retry">${S.retry}</button>`);
    if (current.language !== language) {
      language = current.language;
      editor?.setLanguage(language);
    }
    if (loaded === "ready") {
      if (!editor) editor = createView();
      editor.setReadOnly(readOnly());
    }
    syncFeatures(current);
    drawBanners();
    drawToolbar();
    drawStatus();
    takeLine();
  }

  // --- events ---------------------------------------------------------------------------------

  function menuAt(at: Element, label: string, entries: MenuEntry[]): void {
    const r = at.getBoundingClientRect();
    closeMenu();
    closeMenu = openMenu(doc, label, entries, r.left, r.top);
  }
  status.addEventListener("click", (e) => {
    const at = (e.target as Element).closest<HTMLElement>("button[data-s]");
    const meta = buffer.meta.get();
    if (!at || !meta) return;
    const entry = (label: string, on: boolean, run: () => void): MenuEntry => ({ label, icon: on ? "check" : undefined, disabled: readOnly(), run });
    if (at.dataset.s === "enc") menuAt(at, S.encoding, ENCODINGS.map(([id, label]) => entry(label, meta.encoding === id, () => buffer.setEncoding(id))));
    else menuAt(at, S.eol, EOLS.map((eol) => entry(eol, meta.eol === eol, () => buffer.setEol(eol))));
  });
  function command(id: string): void {
    for (const { handle } of mounted.values()) {
      const action = handle.actions?.().find((a) => a.id === id);
      if (action) return void (action.disabled || action.run());
    }
  }
  toolbar.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.id === `ex-syn-${tabId}`) buffer.setLang(el.value);
  });
  toolbar.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>("button[data-act]")?.dataset.act;
    if (id !== undefined) command(id);
  });
  center.addEventListener("click", (e) => {
    if ((e.target as Element).closest('[data-act="retry"]')) void buffer.reload();
  });
  root.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== "KeyZ") return;
    e.preventDefault();
    e.stopPropagation();
    toggleWrap();
  });

  const offs = [
    // Before the first draw, so the editor is created with the settings.
    effect(() => {
      const next: Record<string, unknown> = {};
      for (const key of OPTION_KEYS) {
        const value = deps.setting<unknown>(`editor.${key}`);
        if (value !== undefined) next[key] = value;
      }
      options = next;
      editor?.setOptions(options);
    }),
    ...[buffer.status, buffer.meta, buffer.banner, buffer.error, buffer.ref, buffer.untitled, buffer.dirty].map((s) => (s.subscribe as (fn: () => void) => () => void)(draw)),
    buffer.text.subscribe((text) => {
      if (editor && text !== held) editor.setValue((held = text));
      drawStatus();
    }),
    ui.state.subscribe(drawSplit),
    workspace.layout.subscribe(takeLine),
  ];
  drawSplit();
  draw();

  return {
    editor: () => editor,
    command,
    focus: () => (editor && !edHost.hidden ? editor.focus() : center.querySelector<HTMLElement>("button")?.focus()),
    shown: (visible) => void (visible && takeLine()),
    menu: () => [
      { label: S.wrap, icon: deps.setting<boolean | undefined>("editor.wordWrap") === false ? undefined : "check", hint: "Alt+Z", run: toggleWrap },
      { label: S.save, hint: "Ctrl+S", disabled: !buffer.dirty.get() && !buffer.banner.get(), run: () => void save() },
      { label: S.reload, disabled: !buffer.ref.get(), run: () => void buffer.reload() },
    ],
    /** Keeps the view over a rename or save-as: the buffer is the same one. */
    update(next) {
      const to = next.route;
      if (buffers.of(tabId) !== buffer) return false;
      const ref = buffer.ref.get();
      if (to.kind === "untitled") return !ref;
      return to.kind === "file" && ref?.project === to.project && ref.path === to.path;
    },
    destroy() {
      for (const off of offs) off();
      closeMenu();
      for (const feature of [...mounted.keys()]) unmountFeature(feature);
      editor?.destroy();
      root.remove();
    },
  };
}
