import type { PanelConfig } from "@kedalion/contract/dashboard";

export type Kid = Node | string | null | undefined | false;
export type Attrs = Record<string, string | number | boolean | null | undefined>;

/** Small element builder; `class` sets the class name, `true` sets an empty attribute, `false`, `null` and `undefined` skip it. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = String(v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) {
    if (kid === undefined || kid === null || kid === false) continue;
    node.append(kid);
  }
  return node;
}

/** A centred hint with an optional second line. */
export function hint(text: string, sub = ""): HTMLElement {
  return h("div", { class: "fd-hint" }, h("b", {}, text), sub ? h("small", { class: "fd-faint" }, sub) : null);
}

export function button(label: string, onClick: () => void, opts: { primary?: boolean; title?: string; type?: "button" | "submit" } = {}): HTMLButtonElement {
  const b = h("button", { type: opts.type ?? "button", class: "nc-btn", "data-variant": opts.primary ? "primary" : null, "data-size": "sm", title: opts.title }, label);
  if (opts.type !== "submit") b.addEventListener("click", onClick);
  return b;
}

export function cfgStr(cfg: PanelConfig, key: string, fallback = ""): string {
  const v = cfg[key];
  return typeof v === "string" ? v : fallback;
}

export function cfgNum(cfg: PanelConfig, key: string, fallback: number): number {
  const v = cfg[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function cfgBool(cfg: PanelConfig, key: string, fallback: boolean): boolean {
  const v = cfg[key];
  return typeof v === "boolean" ? v : fallback;
}

export function cfgList(cfg: PanelConfig, key: string): string[] {
  const v = cfg[key];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export const pad2 = (n: number): string => String(n).padStart(2, "0");
