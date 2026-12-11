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

/** A centred hint with an optional second line and button. */
export function hint(text: string, sub = "", action?: Node): HTMLElement {
  return h("div", { class: "cm-hint" }, h("b", {}, text), sub ? h("small", { class: "cm-faint" }, sub) : null, action);
}

export function button(label: string, onClick: () => void, opts: { primary?: boolean; title?: string } = {}): HTMLButtonElement {
  const b = h("button", { type: "button", class: "nc-btn", "data-variant": opts.primary ? "primary" : null, "data-size": "sm", title: opts.title }, label);
  b.addEventListener("click", onClick);
  return b;
}

export const pad2 = (n: number): string => String(n).padStart(2, "0");
