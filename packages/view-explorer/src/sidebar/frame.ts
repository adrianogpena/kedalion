/** The sidebar beside the tabs: side (`explorer.sidebarSide`), width (`sizes`) and the collapsed state. */
import { SPLIT_MIN_PX } from "../model/split";
import { explorerSidebarStrings as S } from "@kedalion/strings";
import { type Pair, type SplitBox, splitBox } from "./split";

const SIDEBAR_MIN_PX = 180;
const DEFAULTS: Pair = [0.25, 0.75];

export interface Frame {
  place(right: boolean): void;
  /** `sizes` is [sidebar, workspace] on both sides. */
  set(sizes: Pair, hidden: boolean): void;
  destroy(): void;
}

/** Keeps scroll positions and embedded pages where the webview can. */
function move(to: HTMLElement, el: HTMLElement): void {
  const target = to as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
  if (target.moveBefore && el.isConnected && to.isConnected) target.moveBefore(el, null);
  else to.append(el);
}

export function createFrame(host: HTMLElement, side: HTMLElement, work: HTMLElement, onSizes: (sizes: Pair) => void): Frame {
  let box: SplitBox | undefined;
  let right = false;
  let sizes = DEFAULTS;
  let hidden = false;
  const order = (pair: Pair): Pair => (right ? [pair[1], pair[0]] : pair);
  const apply = () => box?.set(order(sizes), hidden ? (right ? 0 : 1) : undefined);

  return {
    place(next) {
      if (box && next === right) return;
      const old = box;
      right = next;
      box = splitBox(host, {
        min: order([SIDEBAR_MIN_PX, SPLIT_MIN_PX]),
        defaults: order(DEFAULTS),
        label: S.resizeSidebar,
        onSizes: (pair) => onSizes(order(pair)),
      });
      const [sidePane, workPane] = right ? [box.panes[1], box.panes[0]] : box.panes;
      sidePane.classList.add("ex-side-pane");
      workPane.classList.add("ex-work-pane");
      move(sidePane, side);
      move(workPane, work);
      old?.el.remove();
      apply();
    },
    set(nextSizes, nextHidden) {
      sizes = nextSizes;
      hidden = nextHidden;
      apply();
    },
    destroy: () => box?.el.remove(),
  };
}
