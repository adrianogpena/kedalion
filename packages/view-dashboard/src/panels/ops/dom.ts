type Kid = Node | string | false | null | undefined;

/** Tiny element builder: attributes as strings (`class`, `data-*`, ...), children as nodes or text. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const kid of kids) if (kid !== false && kid != null) el.append(kid);
  return el;
}

export const chip = (text: string, tone = ""): HTMLElement => h("span", { class: "nc-chip", ...(tone ? { "data-tone": tone } : {}) }, text);

export const dot = (tone: string): HTMLElement => h("span", { class: "nc-dot", ...(tone ? { "data-tone": tone } : {}) });

export function hint(title: string, text = "", ...extra: Kid[]): HTMLElement {
  return h("div", { class: "ops-hint" }, h("b", {}, title), text && h("span", { class: "ops-muted" }, text), ...extra);
}

export function button(label: string, attrs: Record<string, string>, onClick: (ev: MouseEvent) => void): HTMLButtonElement {
  const b = h("button", { type: "button", class: "nc-btn", ...attrs }, label);
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClick(ev);
  });
  return b;
}

export const errText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export const clear = (el: Element): void => {
  while (el.firstChild) el.removeChild(el.firstChild);
};
