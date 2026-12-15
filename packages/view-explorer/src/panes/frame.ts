/** The split tree on nested `nc-split` elements. The pane elements are moved, never made again. */
import "@kedalion/nocturne/split-panes.js";
import { SPLIT_MIN_PX } from "../model/split";
import { explorerPanesStrings as S } from "@kedalion/strings";
import type { SplitNode } from "../types";

type SplitElement = HTMLElement & { set(sizes: number[]): void };
interface Split {
  el: SplitElement;
  cells: HTMLElement[];
  sizes: string;
}

export interface PaneFrame {
  /**
   * Arranges the panes; `solo` is shown alone. The panes that are gone stay in the document until the
   * returned function runs, so what they hold can be moved out first.
   */
  draw(tree: SplitNode, solo: string | undefined): () => void;
}

/** Keeps scroll positions and embedded pages where the webview can. */
export function moveInto(to: HTMLElement, el: HTMLElement): void {
  if (el.parentNode === to) return;
  const target = to as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
  if (target.moveBefore && el.isConnected && to.isConnected) target.moveBefore(el, null);
  else to.append(el);
}

const shapeOf = (node: SplitNode): string => ("pane" in node ? node.pane : `${node.dir}(${node.children.map(shapeOf).join()})`);
const holds = (node: SplitNode, pane: string): boolean => ("pane" in node ? node.pane === pane : node.children.some((c) => holds(c, pane)));

/** The room a node needs along `dir`: side by side the minimums add up. */
export function minPx(node: SplitNode, dir: "row" | "column"): number {
  if ("pane" in node) return SPLIT_MIN_PX;
  const mins = node.children.map((c) => minPx(c, dir));
  return node.dir === dir ? mins.reduce((a, b) => a + b, 0) : Math.max(...mins);
}

/** `host` needs a bounded height; `path` of `onSizes` is the child indexes from the root. */
export function createPaneFrame(host: HTMLElement, paneEl: (id: string) => HTMLElement, onSizes: (path: number[], sizes: number[]) => void): PaneFrame {
  const doc = host.ownerDocument;
  let shape: string | undefined;
  let root: HTMLElement | undefined;
  let splits = new Map<string, Split>();

  function build(node: SplitNode, path: number[], slot: HTMLElement, slots: Map<string, HTMLElement>): void {
    if ("pane" in node) {
      slots.set(node.pane, slot);
      return;
    }
    const el = doc.createElement("nc-split") as SplitElement;
    el.className = "ex-lay";
    el.setAttribute("data-controlled", "");
    // What Enter and a double-click on a line go back to.
    el.dataset.sizes = node.children.map(() => 1 / node.children.length).join();
    if (node.dir === "column") el.dataset.orientation = "vertical";
    const cells = node.children.map((child, i) => {
      const cell = doc.createElement("div");
      cell.className = "nc-split-pane";
      cell.dataset.min = String(minPx(child, node.dir));
      build(child, [...path, i], cell, slots);
      return cell;
    });
    el.append(...cells);
    el.addEventListener("nc-split-change", (e) => {
      const { sizes, final } = (e as CustomEvent<{ sizes: number[]; final: boolean }>).detail;
      if (final) onSizes(path, sizes);
    });
    slot.append(el);
    splits.set(path.join(), { el, cells, sizes: "" });
  }

  function apply(node: SplitNode, path: number[], solo: string | undefined): void {
    if ("pane" in node) return;
    const split = splits.get(path.join())!;
    const alone = solo !== undefined && holds(node, solo);
    split.el.toggleAttribute("data-solo", alone);
    split.cells.forEach((cell, i) => (cell.hidden = alone && !holds(node.children[i]!, solo)));
    // Only a new value: a redraw during a drag must not move the line back.
    if (split.sizes !== (split.sizes = node.sizes.join())) split.el.set(node.sizes);
    node.children.forEach((child, i) => apply(child, [...path, i], solo));
  }

  return {
    draw(tree, solo) {
      let done = () => {};
      const next = shapeOf(tree);
      if (next !== shape) {
        const old = root;
        const slots = new Map<string, HTMLElement>();
        shape = next;
        splits = new Map();
        root = doc.createElement("div");
        root.className = "ex-lay-root";
        build(tree, [], root, slots);
        // Connected before the panes move in: `nc-split` reads its children then, and `moveBefore` needs it.
        host.append(root);
        for (const bar of root.querySelectorAll(".nc-split-bar")) bar.setAttribute("aria-label", S.resize);
        for (const [id, slot] of slots) moveInto(slot, paneEl(id));
        done = () => old?.remove();
      }
      apply(tree, [], solo);
      return done;
    },
  };
}
