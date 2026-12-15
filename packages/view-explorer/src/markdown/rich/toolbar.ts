/** The formatting toolbar: block picker, then buttons; those that do not fit move into a More menu. */
import { redoCommand, undoCommand } from "@milkdown/plugin-history";
import type { Ctx } from "@milkdown/ctx";
import { redoDepth, undoDepth } from "@milkdown/prose/history";
import type { EditorView } from "@milkdown/prose/view";
import { callCommand } from "@milkdown/utils";
import { openMenu } from "../../actions/menu-view";
import { explorerMarkdownStrings as S } from "@kedalion/strings";
import { formatState, type FormatState, splitOverflow } from "./format";

export interface Toolbar {
  /** After a view update: active and disabled states. */
  sync(): void;
  destroy(): void;
}

interface Item {
  label: string;
  text: string;
  /** Command name, or `undo` / `redo`. */
  name: string;
  active?: keyof FormatState;
}

const ITEMS: readonly Item[] = [
  { name: "bold", label: S.bold, text: "B", active: "bold" },
  { name: "italic", label: S.italic, text: "I", active: "italic" },
  { name: "strike", label: S.strike, text: "S̶", active: "strike" },
  { name: "bulletList", label: S.bulletList, text: "•≡", active: "bulletList" },
  { name: "numberedList", label: S.numberedList, text: "1≡", active: "numberedList" },
  { name: "toggleTask", label: S.task, text: "☑" },
  { name: "insertLink", label: S.link, text: "Link", active: "link" },
  { name: "insertFileLink", label: S.fileLink, text: "File" },
  { name: "insertTable", label: S.table, text: "▦" },
  { name: "tableActions", label: S.tableActions, text: "▦⋯" },
  { name: "insertCodeBlock", label: S.codeBlock, text: "</>", active: "codeBlock" },
  { name: "insertMermaid", label: S.mermaid, text: "◇" },
  { name: "undo", label: S.undo, text: "↶" },
  { name: "redo", label: S.redo, text: "↷" },
];

const BLOCKS = [
  ["paragraph", S.paragraph],
  ["h1", S.heading1],
  ["h2", S.heading2],
  ["h3", S.heading3],
] as const;

export function createToolbar(host: HTMLElement, view: EditorView, ctx: Ctx, run: (name: string) => void): Toolbar {
  const doc = host.ownerDocument;
  const select = doc.createElement("select");
  select.className = "nc-input";
  select.setAttribute("aria-label", S.blockType);
  for (const [value, label] of [...BLOCKS, ["other", ""] as const]) {
    const option = doc.createElement("option");
    option.value = value;
    option.textContent = label;
    option.hidden = value === "other";
    select.append(option);
  }
  select.addEventListener("change", () => run(select.value));

  const press = (name: string): void => {
    if (name !== "undo" && name !== "redo") return run(name);
    callCommand(name === "undo" ? undoCommand.key : redoCommand.key)(ctx);
    view.focus();
  };
  const button = (label: string, text: string): HTMLButtonElement => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = "nc-btn";
    el.dataset.size = "sm";
    el.dataset.variant = "quiet";
    el.textContent = text;
    el.title = label;
    el.setAttribute("aria-label", label);
    // The selection stays in the document.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    return el;
  };
  const buttons = ITEMS.map((item) => {
    const el = button(item.label, item.text);
    el.addEventListener("click", () => press(item.name));
    return el;
  });
  const more = button(S.more, "⋯");
  more.setAttribute("aria-haspopup", "menu");
  more.hidden = true;
  more.addEventListener("click", () => {
    const at = more.getBoundingClientRect();
    openMenu(
      doc,
      S.more,
      ITEMS.flatMap((item, i) => (buttons[i]!.hidden ? [{ label: item.label, disabled: buttons[i]!.disabled, run: () => press(item.name) }] : [])),
      at.left,
      at.bottom + 4,
    );
  });
  const row = doc.createElement("span");
  row.className = "ex-mdbar-items";
  row.append(...buttons, more);
  host.append(select, row);

  let widths: number[] | undefined;
  const fit = (): void => {
    if (!row.clientWidth) return;
    if (!widths) {
      widths = buttons.map((b) => b.offsetWidth);
      if (!widths[0]) return void (widths = undefined);
    }
    const gap = parseFloat(doc.defaultView!.getComputedStyle(row).columnGap) || 0;
    const shown = splitOverflow(widths, row.clientWidth, widths[0]!, gap);
    buttons.forEach((b, i) => (b.hidden = i >= shown));
    more.hidden = shown >= buttons.length;
  };
  const Observer = doc.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(fit) : undefined;
  observer?.observe(row);

  return {
    sync() {
      const state = formatState(view.state);
      select.value = state.block;
      ITEMS.forEach((item, i) => {
        if (item.active) buttons[i]!.setAttribute("aria-pressed", String(state[item.active]));
        else if (item.name === "undo") buttons[i]!.disabled = !undoDepth(view.state);
        else if (item.name === "redo") buttons[i]!.disabled = !redoDepth(view.state);
      });
    },
    destroy() {
      observer?.disconnect();
      host.replaceChildren();
    },
  };
}
