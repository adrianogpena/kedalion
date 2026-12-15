/** The Milkdown editor that fills the Markdown tab's `rich` seam: CommonMark + GFM, front matter kept aside. */
import "@milkdown/prose/view/style/prosemirror.css";
import { defaultValueCtx, Editor, editorViewCtx, editorViewOptionsCtx, parserCtx, rootCtx, serializerCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import { history } from "@milkdown/plugin-history";
import { commonmark, htmlSchema, imageSchema, syncHeadingIdPlugin } from "@milkdown/preset-commonmark";
import { gfm } from "@milkdown/preset-gfm";
import type { Node } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { $prose, $view } from "@milkdown/utils";
import { sanitizeHtml } from "../../../../editor/src/markdown";
import { frontmatter, frontmatterEntries, frontmatterTable } from "../../../../editor/src/markdown/frontmatter";
import { isDarkTheme } from "../../../../editor/src/markdown/mermaid";
import { effect } from "../../../../ui/src/core/signal";
import { explorerMarkdownStrings as S } from "@kedalion/strings";
import { imageMark, loadImages } from "../images";
import type { RichContext, RichEditor, RichHandle } from "..";
import { codeBlockView, highlightPlugin, insertMermaid, mermaidKey, mermaidPlugin } from "./code";
import { formatCommand, listEnterKeymap, taskClick } from "./format";
import { EXTERNAL_META, isUserEdit, richValue, splitFrontmatter } from "./frontmatter";
import { headingIdSync, insertLink, navPlugin, relativeLinkPath, scanHeadings } from "./nav";
import { createPopups, findPlugin, type Popups } from "./popups";
import { cellKeys, tableCommand } from "./tables";
import { createToolbar, type Toolbar } from "./toolbar";
import "./rich.css";

/** Sanitized like the rendered view; project images load through `raw`. */
function htmlNode(doc: Document, markup: string, ctx: RichContext): { dom: HTMLElement; update(): false; destroy(): void } {
  const dom = doc.createElement("span");
  dom.className = "md-html";
  dom.append(sanitizeHtml(markup, imageMark, S.imageBlocked));
  const revoke = loadImages(dom, ctx.loadImage);
  return { dom, update: () => false, destroy: revoke };
}

const nodeViews = (ctx: RichContext) => [
  $view(imageSchema.node, () => (node, view) => {
    const img = view.dom.ownerDocument.createElement("img");
    img.setAttribute("src", String(node.attrs.src ?? ""));
    img.alt = String(node.attrs.alt ?? "");
    if (node.attrs.title) img.title = String(node.attrs.title);
    return htmlNode(view.dom.ownerDocument, img.outerHTML, ctx);
  }),
  $view(htmlSchema.node, () => (node, view) => htmlNode(view.dom.ownerDocument, String(node.attrs.value ?? ""), ctx)),
];

/** `onEdit` once per view update after a user change; `onUpdate` after every one. */
const watch = (onEdit: (view: EditorView) => void, onUpdate: (view: EditorView, docChanged: boolean) => void) => {
  let pending = false;
  return $prose(
    () =>
      new Plugin({
        key: new PluginKey("kedalion.richChange"),
        appendTransaction(trs) {
          if (isUserEdit(trs)) pending = true;
          return null;
        },
        view: () => ({
          update(view, prev) {
            onUpdate(view, !view.state.doc.eq(prev.doc));
            if (!pending) return;
            pending = false;
            onEdit(view);
          },
        }),
      }),
  );
};

function drawFront(box: HTMLElement, front: string): void {
  box.hidden = !front;
  if (!front) return box.replaceChildren();
  const yaml = frontmatter(front)?.yaml ?? "";
  const entries = frontmatterEntries(yaml);
  if (entries) return box.replaceChildren(frontmatterTable(entries));
  const pre = box.ownerDocument.createElement("pre");
  pre.textContent = yaml;
  box.replaceChildren(pre);
}

export const richEditor: RichEditor = (context: RichContext): RichHandle => {
  const { buffer, host, state, readOnly, tabId } = context;
  const { deps, projects } = state;
  const doc = host.ownerDocument;
  const file = () => buffer.ref.get() ?? { project: "", path: "" };

  const slot = doc.createElement("div");
  slot.className = "ex-pop-slot";
  const front = doc.createElement("div");
  front.contentEditable = "false";
  const root = doc.createElement("div");
  root.className = "ex-rich";
  host.append(slot, front, root);

  let gone = false;
  let editor: Editor | undefined;
  let ctxOf: Ctx | undefined;
  let view: EditorView | undefined;
  let toolbar: Toolbar | undefined;
  let popups: Popups | undefined;
  let wantsFocus = false;

  /** The text last parsed or emitted, the text the document came from, and that parsed document. */
  const sync = { text: buffer.text.get(), original: buffer.text.get(), ...splitFrontmatter(buffer.text.get()), base: undefined as Node | undefined };
  drawFront(front, sync.front);

  const emit = (v: EditorView): void => {
    if (!ctxOf || !sync.base || readOnly) return;
    const ctx = ctxOf;
    const next = richValue(sync.original, sync.front, v.state.doc.eq(sync.base), () => ctx.get(serializerCtx)(v.state.doc));
    if (next === sync.text) return;
    sync.text = next;
    buffer.edit(next);
  };

  /** A change from outside (source mode, reload): parsed without counting as an edit. */
  const follow = (): void => {
    const text = buffer.text.get();
    if (!ctxOf || !view || text === sync.text) return;
    const split = splitFrontmatter(text);
    const next = ctxOf.get(parserCtx)(split.body);
    // No base while dispatching: follow-ups of the replacement are not edits.
    Object.assign(sync, { text, original: text, ...split, base: undefined });
    if (!next.eq(view.state.doc)) {
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.content).setMeta(EXTERNAL_META, true).setMeta("addToHistory", false));
    }
    sync.base = view.state.doc;
    drawFront(front, sync.front);
  };

  async function insertFileLink(v: EditorView): Promise<void> {
    const ref = file();
    const rootPath = projects.get(ref.project)?.path;
    const folder = ref.path.split("/").slice(0, -1);
    const picked = await deps.ask.file({
      mode: "open",
      purpose: "markdown-link",
      title: S.fileLink,
      ...(rootPath ? { start: [rootPath.replace(/[\\/]$/, ""), ...folder].join("/") } : {}),
    });
    if (picked === undefined || gone) return;
    const target = projects.locate(picked);
    if (target?.project !== ref.project) return deps.notify.notice(S.leavesProject);
    insertLink(v, target.path.split("/").pop()!, relativeLinkPath(ref.path, target.path));
  }

  function command(name: string): void {
    if (!view || !ctxOf) return;
    if (name === "find") return popups?.find();
    if (name === "goToHeading") return popups?.headings();
    if (readOnly) return;
    if (name === "insertLink") popups?.link();
    else if (name === "insertFileLink") void insertFileLink(view);
    else if (name === "insertMermaid") insertMermaid(view);
    else if (!tableCommand(name, ctxOf, view) && formatCommand(name, ctxOf, view)) view.focus();
  }

  const setMermaid = (next: { enabled?: boolean; dark?: boolean }): void => {
    view?.dispatch(view.state.tr.setMeta(mermaidKey, next).setMeta("addToHistory", false));
  };
  const theme = new (doc.defaultView!.MutationObserver)(() => setMermaid({ dark: isDarkTheme() }));
  theme.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const mermaidOn = () => deps.setting<boolean | undefined>("explorer.markdown.mermaid") !== false;

  // A relative link is same-origin for the app's link router.
  const stopLink = (e: Event) => {
    if ((e.target as Element).closest?.("a[href]")) e.preventDefault();
  };
  root.addEventListener("click", stopLink);
  root.addEventListener("auxclick", stopLink);

  const offs: Array<() => void> = [];
  const builder = Editor.make()
    .config((ctx) => {
      ctxOf = ctx;
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, sync.body);
      ctx.update(editorViewOptionsCtx, (prev) => ({ ...prev, editable: () => !readOnly }));
    })
    .use(commonmark.filter((plugin) => plugin !== syncHeadingIdPlugin))
    .use(headingIdSync)
    .use(gfm)
    .use(history)
    .use(nodeViews(context))
    .use(listEnterKeymap)
    .use(taskClick)
    .use(cellKeys)
    .use(highlightPlugin)
    .use(codeBlockView)
    .use(mermaidPlugin(mermaidOn()))
    .use(navPlugin({ follow: context.follow, path: () => file().path }))
    .use(findPlugin)
    .use(
      watch(emit, (_, docChanged) => {
        toolbar?.sync();
        if (docChanged) context.changed();
      }),
    );

  void builder.create().then(
    (made) => {
      if (gone) return void made.destroy();
      editor = made;
      made.action((ctx) => {
        view = ctx.get(editorViewCtx);
        sync.base = view.state.doc;
        popups = createPopups(slot, view);
        if (!readOnly) {
          toolbar = createToolbar(context.toolbar, view, ctx, command);
          toolbar.sync();
        }
        follow();
        offs.push(
          (buffer.text.subscribe as (fn: () => void) => () => void)(follow),
          effect(() => {
            const enabled = mermaidOn();
            queueMicrotask(() => !gone && setMermaid({ enabled }));
          }),
        );
        context.changed();
        if (wantsFocus) view.focus();
      });
    },
    (error: unknown) => deps.notify.errorBar(`explorer.markdown.${tabId}`, S.editorFailed(error instanceof Error ? error.message : String(error))),
  );

  return {
    headings() {
      const v = view;
      return v ? scanHeadings(v.state.doc).flatMap((h) => {
            const el = v.nodeDOM(h.pos) as HTMLElement | null;
            return el ? [{ level: h.level, text: h.text, slug: h.slug, el }] : [];
          })
        : [];
    },
    focus() {
      if (view) view.focus();
      else wantsFocus = true;
    },
    command,
    destroy() {
      gone = true;
      for (const off of offs) off();
      theme.disconnect();
      popups?.close();
      toolbar?.destroy();
      void editor?.destroy();
      slot.remove();
      front.remove();
      root.remove();
    },
  };
};
