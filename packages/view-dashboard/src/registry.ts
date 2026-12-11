/** Panel and side-panel renderer registries (shared; fillers register through their `ext/g<N>.ts`). */
import type { PanelRenderer, SideRenderer } from "./types";

const panels = new Map<string, PanelRenderer>();
const sides = new Map<string, SideRenderer>();

/** Same kind replaces. Returns the unregister function. */
export function registerPanel(r: PanelRenderer): () => void {
  panels.set(r.kind, r);
  return () => {
    if (panels.get(r.kind) === r) panels.delete(r.kind);
  };
}

export function panelRenderer(kind: string): PanelRenderer | undefined {
  return panels.get(kind);
}

export function registeredKinds(): string[] {
  return [...panels.keys()];
}

export function registerSide(r: SideRenderer): () => void {
  sides.set(r.type, r);
  return () => {
    if (sides.get(r.type) === r) sides.delete(r.type);
  };
}

export function sideRenderer(type: string): SideRenderer | undefined {
  return sides.get(type);
}
