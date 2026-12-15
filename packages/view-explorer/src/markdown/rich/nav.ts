/** Headings (list, anchor icon, go to) and links (follow, the link written by Insert file link). */
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import type { Node } from "@milkdown/prose/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/prose/view";
import { $prose } from "@milkdown/utils";
import { CLICK_OFFSET, findAnchor, headingSlugs, type Heading } from "../../../../editor/src/markdown/toc";
import { linkKind } from "../../../../editor/src/markdown/policy";
import { explorerMarkdownStrings as S } from "@kedalion/strings";

export interface DocHeading extends Heading {
  pos: number;
}

export function scanHeadings(doc: Node): DocHeading[] {
  const found: { level: number; text: string; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return true;
    found.push({ level: Number(node.attrs.level), text: node.textContent.trim(), pos });
    return false;
  });
  const slugs = headingSlugs(found.map((h) => h.text));
  return found.map((h, i) => ({ ...h, slug: slugs[i]! }));
}

/** Heading ids from `headingSlugs` (a repeat gets `-1`), in place of Milkdown's `-#2`. */
export const headingIdSync = $prose(() => {
  const fix = (state: EditorState) => {
    let tr = state.tr;
    let changed = false;
    for (const h of scanHeadings(state.doc)) {
      const node = state.doc.nodeAt(h.pos);
      if (!node || node.attrs.id === h.slug) continue;
      tr = tr.setNodeMarkup(h.pos, undefined, { ...node.attrs, id: h.slug });
      changed = true;
    }
    return changed ? tr.setMeta("addToHistory", false) : null;
  };
  return new Plugin({
    key: new PluginKey("kedalion.headingIds"),
    appendTransaction: (_trs, _old, state) => fix(state),
    view(view) {
      const tr = fix(view.state);
      if (tr) view.dispatch(tr);
      return {};
    },
  });
});

export function revealHeading(view: EditorView, pos: number): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1))));
  const el = view.nodeDOM(pos) as HTMLElement | null;
  if (!el?.style) return;
  el.style.scrollMarginTop = `${CLICK_OFFSET}px`;
  el.scrollIntoView?.({ block: "start" });
}

/** `[label](relative path)` from one project file to another, spaces and `# ? % ( ) < >` percent-encoded. */
export function relativeLinkPath(fromFile: string, toFile: string): string {
  const dir = fromFile.split("/").slice(0, -1);
  const to = toFile.split("/");
  let common = 0;
  while (common < dir.length && common < to.length - 1 && dir[common] === to[common]) common++;
  const encode = (s: string) => s.replace(/[ #?%()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return [...Array<string>(dir.length - common).fill(".."), ...to.slice(common)].map(encode).join("/");
}

/** Inserts `[label](href)`; a selected text becomes the label. */
export function insertLink(view: EditorView, label: string, href: string): void {
  const { state } = view;
  const type = state.schema.marks.link;
  if (!type) return;
  const selected = state.selection.empty ? "" : state.doc.textBetween(state.selection.from, state.selection.to);
  view.dispatch(state.tr.replaceSelectionWith(state.schema.text(selected || label, [type.create({ href })]), false).scrollIntoView());
  view.focus();
}

/** The href of the link a collapsed cursor sits inside (not at its edge). */
export function linkHrefAtCursor(state: EditorState): string | null {
  const { selection } = state;
  const type = state.schema.marks.link;
  if (!type || !selection.empty) return null;
  const before = selection.$from.nodeBefore;
  const after = selection.$from.nodeAfter;
  const a = before && type.isInSet(before.marks);
  const b = after && type.isInSet(after.marks);
  return a && b && a.attrs.href === b.attrs.href ? String(a.attrs.href ?? "") : null;
}

export interface NavDeps {
  /** A relative or `http(s)` link. */
  follow(href: string): void;
  /** The open file, for the copied heading link. */
  path(): string;
}

function followIn(view: EditorView, href: string, deps: NavDeps): boolean {
  const kind = linkKind(href);
  if (kind === "anchor") {
    const heading = findAnchor(scanHeadings(view.state.doc), href);
    if (heading) revealHeading(view, heading.pos);
  } else if (kind) deps.follow(href);
  return !!kind;
}

function anchorButton(view: EditorView, slug: string, deps: NavDeps): HTMLElement {
  const button = view.dom.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "ex-anchor";
  button.contentEditable = "false";
  button.textContent = "#";
  button.title = S.copyHeadingLink;
  button.setAttribute("aria-label", S.copyHeadingLink);
  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", (e) => {
    e.preventDefault();
    void copyText(`${deps.path()}#${slug}`).then((ok: boolean) => {
      if (!ok) return;
      button.textContent = "✓";
      setTimeout(() => (button.textContent = "#"), 1200);
    });
  });
  return button;
}

/** Ctrl+click or Enter inside a link follows it; every heading gets its anchor icon. */
export const navPlugin = (deps: NavDeps) =>
  $prose(() => {
    const cache = new WeakMap<Node, DecorationSet>();
    return new Plugin({
      key: new PluginKey("kedalion.richNav"),
      props: {
        handleClick(view, _pos, event) {
          if (!(event.ctrlKey || event.metaKey)) return false;
          const href = (event.target as Element | null)?.closest?.("a")?.getAttribute("href");
          return !!href && followIn(view, href, deps);
        },
        handleKeyDown(view, event) {
          if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey) return false;
          const href = linkHrefAtCursor(view.state);
          return !!href && followIn(view, href, deps);
        },
        decorations(state) {
          let set = cache.get(state.doc);
          if (!set) {
            set = DecorationSet.create(
              state.doc,
              scanHeadings(state.doc).map((h) => Decoration.widget(h.pos + 1, (view) => anchorButton(view, h.slug, deps), { side: -1, ignoreSelection: true, key: `anchor:${h.slug}` })),
            );
            cache.set(state.doc, set);
          }
          return set;
        },
      },
    });
  });
