/** The boxes that sit over the document: find, go to heading and the link address. */
import { filterHeadings } from "../../../../editor/src/markdown/toc";
import type { Node } from "@milkdown/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/prose/view";
import { $prose } from "@milkdown/utils";
import { explorerMarkdownStrings as S } from "@kedalion/strings";
import { applyLink, currentHref } from "./format";
import { revealHeading, scanHeadings } from "./nav";

interface Match {
  from: number;
  to: number;
}

/** Case-insensitive matches inside single text nodes. */
export function findMatches(doc: Node, query: string): Match[] {
  const out: Match[] = [];
  const q = query.toLowerCase();
  if (!q) return out;
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const text = node.text.toLowerCase();
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push({ from: pos + i, to: pos + i + q.length });
  });
  return out;
}

interface FindState {
  query: string;
  current: number;
}
const findKey = new PluginKey<FindState>("kedalion.richFind");

export const findPlugin = $prose(
  () =>
    new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => ({ query: "", current: -1 }),
        apply: (tr, old) => (tr.getMeta(findKey) as FindState | undefined) ?? old,
      },
      props: {
        decorations(state) {
          const s = findKey.getState(state);
          if (!s?.query) return null;
          return DecorationSet.create(
            state.doc,
            findMatches(state.doc, s.query).map((m, i) => Decoration.inline(m.from, m.to, { class: i === s.current ? "ex-hit ex-hit-current" : "ex-hit" })),
          );
        },
      },
    }),
);

export interface Popups {
  find(): void;
  headings(): void;
  link(): void;
  close(): void;
}

/** One box at a time, in `slot`; Escape closes it and gives the focus back to the editor. */
export function createPopups(slot: HTMLElement, view: EditorView): Popups {
  const doc = slot.ownerDocument;
  let onClose: (() => void) | undefined;

  function close(focus = true): void {
    if (!slot.firstChild) return;
    onClose?.();
    onClose = undefined;
    slot.replaceChildren();
    if (focus) view.focus();
  }

  function open(label: string): { box: HTMLElement; input: HTMLInputElement } {
    close(false);
    const box = doc.createElement("div");
    box.className = "ex-pop";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", label);
    const input = doc.createElement("input");
    input.className = "nc-input";
    input.placeholder = label;
    input.spellcheck = false;
    input.setAttribute("aria-label", label);
    box.append(input);
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    });
    slot.append(box);
    return { box, input };
  }

  function find(): void {
    const { from, to } = view.state.selection;
    const selected = to - from > 200 ? "" : view.state.doc.textBetween(from, to, "\n");
    const { box, input } = open(S.find);
    const count = doc.createElement("output");
    box.append(count);
    let current = -1;
    const show = (): void => {
      const matches = findMatches(view.state.doc, input.value);
      count.textContent = !input.value ? "" : matches.length ? `${current + 1}/${matches.length}` : S.findNone;
      view.dispatch(view.state.tr.setMeta(findKey, { query: input.value, current }).setMeta("addToHistory", false));
    };
    input.addEventListener("input", () => {
      current = -1;
      show();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const matches = findMatches(view.state.doc, input.value);
      if (!matches.length) return;
      current = (current + (e.shiftKey ? -1 : 1) + matches.length) % matches.length;
      const m = matches[current]!;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)).setMeta("addToHistory", false));
      // The input has the focus, so ProseMirror does not scroll by itself.
      const at = view.domAtPos(m.from).node;
      (at.nodeType === 1 ? (at as Element) : at.parentElement)?.scrollIntoView?.({ block: "center" });
      show();
    });
    onClose = () => view.dispatch(view.state.tr.setMeta(findKey, { query: "", current: -1 }).setMeta("addToHistory", false));
    input.value = selected.includes("\n") ? "" : selected;
    input.focus();
    input.select();
    show();
  }

  function headings(): void {
    const all = scanHeadings(view.state.doc);
    const { box, input } = open(S.goToHeading);
    const list = doc.createElement("div");
    list.className = "ex-pop-list";
    box.append(list);
    let shown = all;
    let active = 0;
    const pick = (i: number): void => {
      const heading = shown[i];
      close();
      if (heading) revealHeading(view, heading.pos);
    };
    const draw = (): void => {
      list.replaceChildren(
        ...shown.map((h, i) => {
          const item = doc.createElement("button");
          item.type = "button";
          item.className = "nc-menu-item";
          item.style.paddingInlineStart = `${h.level * 0.75}rem`;
          item.textContent = h.text;
          item.setAttribute("aria-current", String(i === active));
          item.addEventListener("click", () => pick(i));
          return item;
        }),
      );
      list.children[active]?.scrollIntoView?.({ block: "nearest" });
    };
    input.addEventListener("input", () => {
      shown = filterHeadings(all, input.value);
      active = 0;
      draw();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") pick(active);
      else if (e.key === "ArrowDown") active = Math.min(active + 1, shown.length - 1);
      else if (e.key === "ArrowUp") active = Math.max(active - 1, 0);
      else return;
      e.preventDefault();
      if (e.key !== "Enter") draw();
    });
    draw();
    input.focus();
  }

  function link(): void {
    const { input } = open(S.linkAddress);
    input.value = currentHref(view.state);
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      applyLink(view, input.value);
      close();
    });
    input.focus();
    input.select();
  }

  return { find, headings, link, close: () => close(false) };
}
