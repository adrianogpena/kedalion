export type Kid = Node | string | null | undefined | false;

/** Element builder; strings become text nodes (never HTML). `class` sets the class; `true` sets an empty attribute. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | number | boolean | undefined> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

export const icon = (name: string): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
};

export function button(label: string, attrs: Record<string, string | number | boolean | undefined> = {}, onClick?: (e: MouseEvent) => void): HTMLButtonElement {
  const b = h("button", { type: "button", class: "nc-btn", "data-size": "sm", ...attrs }, label);
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

export function table(head: string[], rows: (string | number)[][], numFrom = 1): HTMLElement {
  const thead = h("thead", {}, h("tr", {}, ...head.map((c, i) => h("th", i >= numFrom ? { class: "nc-num-cell" } : {}, c))));
  const tbody = h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c, i) => h("td", i >= numFrom ? { class: "nc-num-cell" } : {}, String(c))))));
  return h("div", { class: "nc-table-wrap" }, h("table", { class: "nc-table" }, thead, tbody));
}

export const box = (title: string, ...kids: Kid[]): HTMLElement => h("section", { class: "tj-box" }, h("h3", { class: "nc-label" }, title), ...kids);

export function setKids(el: HTMLElement, ...kids: Kid[]): void {
  el.replaceChildren(...(kids.filter(Boolean) as (Node | string)[]));
}
