type Attrs = Record<string, string | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, attrs?: Attrs, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? "" : v);
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

export interface BtnSpec {
  label: string;
  icon?: string;
  variant?: "primary" | "danger" | "quiet";
  title?: string;
  disabled?: boolean;
  act: string;
  onClick(): void;
}

export function button(spec: BtnSpec): HTMLButtonElement {
  const b = h("button", "nc-btn", { type: "button", "data-size": "sm", "data-variant": spec.variant, "data-a": spec.act, title: spec.title, disabled: spec.disabled }, spec.label);
  if (spec.icon) b.prepend(icon(spec.icon));
  b.addEventListener("click", () => spec.onClick());
  return b;
}

export function badge(text: string, variant: "live" | "quiet", tone: string | null, title?: string): HTMLElement {
  const b = h("span", "nc-badge", { "data-variant": variant, title });
  if (tone) b.append(h("span", `nc-dot nc-tone-${tone}`));
  b.append(document.createTextNode(text));
  return b;
}

export function emptyState(title: string, text: string, extra?: HTMLElement): HTMLElement {
  const box = h("div", "nc-empty ag-pane-empty", { role: "status" });
  box.append(h("h3", undefined, undefined, title), h("p", undefined, undefined, text));
  if (extra) box.append(extra);
  return box;
}

export function icon(name: string): SVGElement {
  const wrap = document.createElement("span");
  wrap.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return wrap.firstElementChild as SVGElement;
}
