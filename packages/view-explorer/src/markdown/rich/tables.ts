/** GFM tables: insert, Tab between cells, rows, columns, alignment and the actions menu. */
import { type CmdKey, commandsCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import { addColAfterCommand, addColBeforeCommand, addRowAfterCommand, addRowBeforeCommand, insertTableCommand } from "@milkdown/preset-gfm";
import { keymap } from "@milkdown/prose/keymap";
import type { Command, EditorState } from "@milkdown/prose/state";
import { deleteColumn, deleteRow, deleteTable, goToNextCell, isInTable, selectedRect } from "@milkdown/prose/tables";
import type { EditorView } from "@milkdown/prose/view";
import { $prose } from "@milkdown/utils";
import type { MenuEntry } from "../../actions/menu";
import { openMenu } from "../../actions/menu-view";
import { explorerMarkdownStrings as S } from "@kedalion/strings";

export type TableAlign = "left" | "center" | "right";

/** Markdown keeps one alignment per column, so every cell of the selected columns gets it. */
export function setColumnAlign(align: TableAlign): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (dispatch) {
      const rect = selectedRect(state);
      const tr = state.tr;
      for (const pos of rect.map.cellsInRect({ left: rect.left, right: rect.right, top: 0, bottom: rect.map.height })) {
        const at = rect.tableStart + pos;
        const cell = tr.doc.nodeAt(at);
        if (cell && cell.attrs.alignment !== align) tr.setNodeMarkup(at, null, { ...cell.attrs, alignment: align });
      }
      dispatch(tr);
    }
    return true;
  };
}

export function columnAlign(state: EditorState): TableAlign | null {
  if (!isInTable(state)) return null;
  const rect = selectedRect(state);
  const cell = state.doc.nodeAt(rect.tableStart + rect.map.map[rect.left]!);
  return (cell?.attrs.alignment as TableAlign | null) ?? "left";
}

const call = <T>(ctx: Ctx, key: CmdKey<T>, payload?: T): boolean => ctx.get(commandsCtx).call(key, payload);

/** Tab moves to the next cell and adds a row past the last one; Shift+Tab moves back. */
export const cellKeys = $prose((ctx) =>
  keymap({
    Tab: (state, dispatch, view) => {
      if (!isInTable(state)) return false;
      if (goToNextCell(1)(state, dispatch)) return true;
      if (!call(ctx, addRowAfterCommand.key)) return false;
      return view ? goToNextCell(1)(view.state, view.dispatch) : true;
    },
    "Shift-Tab": (state, dispatch) => {
      if (!isInTable(state)) return false;
      goToNextCell(-1)(state, dispatch);
      return true;
    },
  }),
);

function openTableMenu(ctx: Ctx, view: EditorView): void {
  const prose = (command: Command) => () => {
    command(view.state, view.dispatch);
    view.focus();
  };
  const milk = (key: CmdKey<unknown>) => () => {
    call(ctx, key);
    view.focus();
  };
  const current = columnAlign(view.state);
  const align = (value: TableAlign, label: string) => ({ label, hint: current === value ? "✓" : undefined, run: prose(setColumnAlign(value)) });
  const entries: MenuEntry[] = [
    { label: S.rowAbove, run: milk(addRowBeforeCommand.key) },
    { label: S.rowBelow, run: milk(addRowAfterCommand.key) },
    { label: S.colLeft, run: milk(addColBeforeCommand.key) },
    { label: S.colRight, run: milk(addColAfterCommand.key) },
    "sep",
    align("left", S.alignLeft),
    align("center", S.alignCenter),
    align("right", S.alignRight),
    "sep",
    { label: S.deleteRow, danger: true, run: prose(deleteRow) },
    { label: S.deleteColumn, danger: true, run: prose(deleteColumn) },
    { label: S.deleteTable, danger: true, run: prose(deleteTable) },
  ];
  const at = view.coordsAtPos(view.state.selection.head);
  openMenu(view.dom.ownerDocument, S.tableActions, entries, at.left, at.bottom + 2);
}

export function tableCommand(name: string, ctx: Ctx, view: EditorView): boolean {
  if (name === "insertTable") call(ctx, insertTableCommand.key, { row: 3, col: 3 });
  else if (!isInTable(view.state)) return false;
  else if (name === "addTableRow") call(ctx, addRowAfterCommand.key);
  else if (name === "addTableColumn") call(ctx, addColAfterCommand.key);
  else if (name === "tableActions") {
    openTableMenu(ctx, view);
    return true;
  } else return false;
  view.focus();
  return true;
}
