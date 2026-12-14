/** Formatting: lists, tasks, links, list Enter and checkbox clicks. */
import { toggleEmphasisCommand, toggleStrongCommand, createCodeBlockCommand, turnIntoTextCommand, wrapInHeadingCommand } from "@milkdown/preset-commonmark";
import { toggleStrikethroughCommand } from "@milkdown/preset-gfm";
import type { Ctx } from "@milkdown/ctx";
import { newlineInCode } from "@milkdown/prose/commands";
import type { Mark, MarkType, Node } from "@milkdown/prose/model";
import { liftListItem, splitListItem, wrapInList } from "@milkdown/prose/schema-list";
import { type Command, type EditorState, Plugin, PluginKey } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { $prose, $useKeymap, callCommand } from "@milkdown/utils";

export type BlockKind = "paragraph" | "h1" | "h2" | "h3" | "other";

export interface FormatState {
  block: BlockKind;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  link: boolean;
  bulletList: boolean;
  numberedList: boolean;
  codeBlock: boolean;
}

/** A plain item becomes an open task, a task flips. */
export const nextChecked = (checked: boolean | null | undefined): boolean => (checked == null ? false : !checked);

/** Attributes of the item Enter makes after `attrs`: a task continues as an open task. */
export const splitItemAttrs = (attrs: Record<string, unknown>): Record<string, unknown> => ({ ...attrs, checked: attrs.checked == null ? null : false });

/** How many of the toolbar items fit in `available` px; when not all do, room is kept for the More button. */
export function splitOverflow(widths: readonly number[], available: number, moreWidth: number, gap: number): number {
  const total = widths.reduce((sum, w, i) => sum + w + (i ? gap : 0), 0);
  if (total <= available) return widths.length;
  let used = moreWidth;
  let count = 0;
  for (const w of widths) {
    if (used + gap + w > available) break;
    used += gap + w;
    count++;
  }
  return count;
}

function hasMark(state: EditorState, type: MarkType | undefined): boolean {
  if (!type) return false;
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks ?? $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

function ancestor(state: EditorState, ...names: string[]): { node: Node; pos: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (names.includes(node.type.name)) return { node, pos: $from.before(d) };
  }
  return null;
}

const listAround = (state: EditorState) => ancestor(state, "bullet_list", "ordered_list");

export function formatState(state: EditorState): FormatState {
  const { marks } = state.schema;
  const parent = state.selection.$from.parent;
  const level = parent.type.name === "heading" ? Number(parent.attrs.level) : 0;
  const list = listAround(state)?.node.type.name;
  return {
    block: parent.type.name === "paragraph" ? "paragraph" : level >= 1 && level <= 3 ? (`h${level}` as BlockKind) : "other",
    bold: hasMark(state, marks.strong),
    italic: hasMark(state, marks.emphasis),
    strike: hasMark(state, marks.strike_through),
    link: hasMark(state, marks.link),
    bulletList: list === "bullet_list",
    numberedList: list === "ordered_list",
    codeBlock: parent.type.name === "code_block",
  };
}

/** Wraps the block, switches the list's kind, or lifts the item out of a list of that kind. */
export function toggleList(kind: "bullet_list" | "ordered_list"): Command {
  return (state, dispatch) => {
    const target = state.schema.nodes[kind];
    const item = state.schema.nodes.list_item;
    if (!target || !item) return false;
    const list = listAround(state);
    if (list?.node.type === target) return liftListItem(item)(state, dispatch);
    if (!list) return wrapInList(target)(state, dispatch);
    const attrs = kind === "ordered_list" ? { order: 1, spread: list.node.attrs.spread } : { spread: list.node.attrs.spread };
    dispatch?.(state.tr.setNodeMarkup(list.pos, target, attrs));
    return true;
  };
}

/** Flips the checkbox of the item at the cursor; a plain item or block becomes an open task. */
export const toggleTask: Command = (state, dispatch) => {
  const item = ancestor(state, "list_item");
  if (item) {
    dispatch?.(state.tr.setNodeMarkup(item.pos, undefined, { ...item.node.attrs, checked: nextChecked(item.node.attrs.checked) }));
    return true;
  }
  const bullet = state.schema.nodes.bullet_list;
  if (!bullet) return false;
  return wrapInList(bullet)(
    state,
    dispatch &&
      ((tr) => {
        const { $from } = tr.selection;
        for (let d = $from.depth; d > 0; d--) {
          const node = $from.node(d);
          if (node.type.name !== "list_item") continue;
          tr.setNodeMarkup($from.before(d), undefined, { ...node.attrs, checked: false });
          break;
        }
        dispatch(tr);
      }),
  );
};

/** Enter in a list: a code line inside fenced code, exit on an empty item, a task continues as an open task. */
const listEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const item = state.schema.nodes.list_item;
  if (!item || !empty || $from.depth < 2) return false;
  if ($from.parent.type.spec.code) return ancestor(state, "list_item") ? newlineInCode(state, dispatch) : false;
  const li = $from.node(-1);
  if (li.type !== item) return false;
  if ($from.parent.content.size === 0 && li.childCount === 1) return liftListItem(item)(state, dispatch);
  return splitListItem(item, splitItemAttrs(li.attrs))(state, dispatch);
};

export const listEnterKeymap = $useKeymap("kedalionListEnter", {
  ListEnter: { shortcuts: "Enter", priority: 100, command: () => listEnter },
});

/** The checkbox is drawn in the item's left padding; a click there toggles it. */
export const taskClick = $prose(
  () =>
    new Plugin({
      key: new PluginKey("kedalion.taskClick"),
      props: {
        handleDOMEvents: {
          mousedown(view, event) {
            const li = (event.target as Element | null)?.closest?.('li[data-item-type="task"]');
            if (!view.editable || !li || !view.dom.contains(li)) return false;
            const offset = event.clientX - li.getBoundingClientRect().left;
            const pad = parseFloat(li.ownerDocument.defaultView!.getComputedStyle(li).paddingLeft) || 0;
            if (offset < 0 || offset >= pad) return false;
            event.preventDefault();
            const $pos = view.state.doc.resolve(view.posAtDOM(li, 0));
            for (let d = $pos.depth; d > 0; d--) {
              const node = $pos.node(d);
              if (node.type.name !== "list_item") continue;
              view.dispatch(view.state.tr.setNodeMarkup($pos.before(d), undefined, { ...node.attrs, checked: nextChecked(node.attrs.checked) }));
              return true;
            }
            return false;
          },
        },
      },
    }),
);

/** The range around the cursor of contiguous text carrying the same link mark. */
function linkRangeAt(state: EditorState, type: MarkType): { from: number; to: number; mark: Mark } | null {
  const { $from } = state.selection;
  const start = $from.start();
  const parts: Array<{ from: number; to: number; mark: Mark | undefined }> = [];
  $from.parent.forEach((child, offset) => {
    parts.push({ from: start + offset, to: start + offset + child.nodeSize, mark: type.isInSet(child.marks) ?? undefined });
  });
  const at = parts.findIndex((p) => p.mark && p.from <= $from.pos && $from.pos <= p.to);
  if (at < 0) return null;
  const mark = parts[at]!.mark!;
  let lo = at;
  let hi = at;
  while (lo > 0 && parts[lo - 1]!.mark?.eq(mark)) lo--;
  while (hi < parts.length - 1 && parts[hi + 1]!.mark?.eq(mark)) hi++;
  return { from: parts[lo]!.from, to: parts[hi]!.to, mark };
}

/** The href of the link at the selection, "" when there is none. */
export function currentHref(state: EditorState): string {
  const type = state.schema.marks.link;
  if (!type) return "";
  const { from, to, empty } = state.selection;
  if (empty) return String(linkRangeAt(state, type)?.mark.attrs.href ?? "");
  let href = "";
  state.doc.nodesBetween(from, to, (n) => {
    const mark = type.isInSet(n.marks);
    if (mark && !href) href = String(mark.attrs.href ?? "");
    return !href;
  });
  return href;
}

/** Sets the link of the selection (or at the cursor); empty removes it, no selection inserts the URL as text. */
export function applyLink(view: EditorView, input: string): void {
  const { state } = view;
  const type = state.schema.marks.link;
  if (!type) return;
  const href = input.trim();
  let { from, to } = state.selection;
  if (from === to) {
    const range = linkRangeAt(state, type);
    if (range) ({ from, to } = range);
  }
  const tr = state.tr;
  if (from === to) {
    if (!href) return;
    tr.insertText(href, from).addMark(from, from + href.length, type.create({ href }));
  } else {
    tr.removeMark(from, to, type);
    if (href) tr.addMark(from, to, type.create({ href }));
  }
  view.dispatch(tr.scrollIntoView());
}

/** The commands Milkdown or ProseMirror already has, by command name. */
export function formatCommand(name: string, ctx: Ctx, view: EditorView): boolean {
  const prose = (command: Command) => command(view.state, view.dispatch);
  switch (name) {
    case "bold":
      return callCommand(toggleStrongCommand.key)(ctx);
    case "italic":
      return callCommand(toggleEmphasisCommand.key)(ctx);
    case "strike":
      return callCommand(toggleStrikethroughCommand.key)(ctx);
    case "paragraph":
      return callCommand(turnIntoTextCommand.key)(ctx);
    case "h1":
    case "h2":
    case "h3":
      return callCommand(wrapInHeadingCommand.key, Number(name[1]))(ctx);
    case "bulletList":
      return prose(toggleList("bullet_list"));
    case "numberedList":
      return prose(toggleList("ordered_list"));
    case "toggleTask":
      return prose(toggleTask);
    case "insertCodeBlock":
      return callCommand(createCodeBlockCommand.key)(ctx);
    default:
      return false;
  }
}
