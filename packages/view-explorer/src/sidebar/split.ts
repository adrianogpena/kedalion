/** Two panes on Nocturne's `nc-split`, of which one can be shown alone without moving the other in the DOM. */
import "@kedalion/nocturne/split-panes.js";

export type Pair = [number, number];

export interface SplitBox {
  el: HTMLElement;
  panes: [HTMLElement, HTMLElement];
  /** `solo` is the index of the pane shown alone. */
  set(sizes: Pair, solo?: 0 | 1): void;
}

export interface SplitOptions {
  vertical?: boolean;
  min: Pair;
  /** A double-click on the line goes back to these. */
  defaults: Pair;
  label: string;
  /** The user moved the line. */
  onSizes(sizes: Pair): void;
}

/** Appends the split to `host`, which needs a bounded height. */
export function splitBox(host: HTMLElement, opts: SplitOptions): SplitBox {
  const doc = host.ownerDocument;
  const el = doc.createElement("nc-split") as HTMLElement & { set(sizes: number[]): void };
  el.className = "ex-split";
  el.setAttribute("data-controlled", "");
  el.dataset.sizes = opts.defaults.join(",");
  if (opts.vertical) el.dataset.orientation = "vertical";
  const newPane = (min: number): HTMLElement => {
    const pane = doc.createElement("div");
    pane.className = "nc-split-pane";
    pane.dataset.min = String(min);
    return pane;
  };
  const panes: [HTMLElement, HTMLElement] = [newPane(opts.min[0]), newPane(opts.min[1])];
  el.append(...panes);
  // The element reads its panes when it is connected.
  host.append(el);
  el.querySelector(".nc-split-bar")?.setAttribute("aria-label", opts.label);
  el.addEventListener("nc-split-change", (e) => {
    const { sizes, final } = (e as CustomEvent<{ sizes: number[]; final: boolean }>).detail;
    if (e.target === el && final) opts.onSizes([sizes[0]!, sizes[1]!]);
  });
  let last = "";
  return {
    el,
    panes,
    set(sizes, solo) {
      el.toggleAttribute("data-solo", solo !== undefined);
      panes.forEach((pane, i) => (pane.hidden = solo !== undefined && solo !== i));
      // Only a new value: a redraw during a drag must not move the line back.
      if (last === (last = sizes.join())) return;
      el.set(sizes);
    },
  };
}
