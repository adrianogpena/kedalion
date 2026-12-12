import "../css/overlays.css";
import type { Ask } from "../../../ui/src/core/services";
import type { BrowserCtx, ViewportHandle } from "../ctx";
import { mountChooser } from "./chooser";
import { mountContextMenu } from "./contextmenu";
import { mountDialogs } from "./dialogs";
import { createMenuHost } from "./menu";
import { mountMessages } from "./messages";
import { mountPaused } from "./paused";
import { mountSelect } from "./select";
import { mountStage } from "./stage";

export interface OverlayDeps {
  ask?: Pick<Ask, "file">;
}

/** Fills the stage, pause and dialog hosts inside `vp.root`; owns the menus, file chooser and download lines. */
export function mountOverlays(vp: ViewportHandle, ctx: BrowserCtx, deps: OverlayDeps = {}): () => void {
  const host = (sel: string): HTMLElement => {
    const el = vp.root.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`Browser viewport has no ${sel}`);
    return el;
  };
  const menus = createMenuHost();
  const offs = [
    mountStage(ctx, host(".nc-viewport-stage")),
    mountPaused(ctx, host(".nc-viewport-pause")),
    mountDialogs(vp, ctx, host(".nc-viewport-dialog")),
    mountSelect(vp, ctx, menus),
    mountContextMenu(vp, ctx, menus),
    mountChooser(vp, ctx, deps.ask),
    mountMessages(ctx),
  ];
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const off of offs) off();
    menus.closeAll();
  };
}
