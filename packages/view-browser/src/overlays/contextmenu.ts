import type { BrowserCtx, ViewportHandle } from "../ctx";
import { browserOverlaysStrings as S } from "@kedalion/strings";
import type { MenuHost } from "./menu";

/** Right click on the page (the page did not call preventDefault): Cut, Copy, Paste, Select all. */
export function mountContextMenu(vp: ViewportHandle, ctx: BrowserCtx, menus: MenuHost): () => void {
  return ctx.store.on("contextmenu", (msg) => {
    const tab = ctx.store.activeId.get();
    if (tab !== undefined && msg.tab !== tab) return;
    const at = vp.toLocal(msg.x, msg.y);
    const chord = (k: "a" | "c" | "x") => () => {
      vp.focus();
      vp.chord(k);
    };
    menus.open(
      [
        { label: S.cut, hint: S.hintCut, run: chord("x") },
        { label: S.copy, hint: S.hintCopy, run: chord("c") },
        {
          label: S.paste,
          hint: S.hintPaste,
          run: () => {
            vp.focus();
            void vp.paste();
          },
        },
        { label: "", sep: true },
        { label: S.selectAll, hint: S.hintSelectAll, run: chord("a") },
      ],
      at,
      vp.root,
    );
  });
}
