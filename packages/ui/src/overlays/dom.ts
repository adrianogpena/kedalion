export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  attrs: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

export function icon(name: string): HTMLElement {
  const wrap = document.createElement("span");
  wrap.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return wrap.firstElementChild as HTMLElement;
}

export function iconButton(name: string, label: string): HTMLButtonElement {
  const b = el("button", "nc-btn", { type: "button", "data-icon": "", "data-variant": "quiet", "data-size": "sm", "aria-label": label });
  b.append(icon(name));
  return b;
}

export function showPopover(e: HTMLElement): void {
  const p = e as HTMLElement & { showPopover?: () => void; matches(s: string): boolean };
  try {
    if (typeof p.showPopover === "function" && !p.matches(":popover-open")) p.showPopover();
  } catch {
    // popover unsupported: the element is shown as a plain fixed box
  }
}

export function hidePopover(e: HTMLElement): void {
  const p = e as HTMLElement & { hidePopover?: () => void; matches(s: string): boolean };
  try {
    if (typeof p.hidePopover === "function" && p.matches(":popover-open")) p.hidePopover();
  } catch {
    // popover unsupported
  }
}
