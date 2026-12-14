/** Small DOM builders of the Terminal settings controls. */
export function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

export function button(doc: Document, label: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  return h(doc, "button", { class: "nc-btn", type: "button", ...attrs }, label);
}

export function select(doc: Document, attrs: Record<string, string>, options: [string, string][], value: string): [HTMLElement, HTMLSelectElement] {
  const el = h(doc, "select", { class: "nc-input", ...attrs });
  fillSelect(el, options, value);
  const wrap = h(doc, "span", { class: "nc-input-wrap", "data-end": "" }, el);
  wrap.insertAdjacentHTML("beforeend", '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg>');
  return [wrap, el];
}

export function fillSelect(el: HTMLSelectElement, options: [string, string][], value: string): void {
  el.replaceChildren(...options.map(([v, text]) => h(el.ownerDocument, "option", { value: v }, text)));
  el.value = value;
}
