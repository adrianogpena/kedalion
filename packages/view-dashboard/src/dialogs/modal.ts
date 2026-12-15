import { dashboardDialogsStrings as S } from "@kedalion/strings";

export interface Modal {
  dlg: HTMLDialogElement;
  body: HTMLElement;
  foot: HTMLElement;
  setTitle(t: string): void;
  close(): void;
}

export function h<K extends keyof HTMLElementTagNameMap>(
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

export function button(label: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  return h("button", "nc-btn", { type: "button", ...attrs }, label);
}

/** A Nocturne dialog shell (header, body, footer) opened modally; `onClose` runs once on every way out. */
export function modal(opts: { title: string; wide?: boolean; onClose(): void }): Modal {
  const dlg = h("dialog", "nc-dialog", { "aria-label": opts.title });
  if (opts.wide) dlg.setAttribute("data-wide", "");
  const head = h("header", "nc-dialog-head");
  const title = h("h2", "", {}, opts.title);
  const x = h("button", "nc-btn", { type: "button", "data-icon": "", "data-variant": "quiet", "data-size": "sm", "aria-label": S.close, "data-act": "close" });
  x.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
  head.append(title, x);
  const body = h("div", "nc-dialog-body");
  const foot = h("footer", "nc-dialog-foot");
  dlg.append(head, body, foot);
  let done = false;
  const close = (): void => {
    if (done) return;
    done = true;
    try {
      if (dlg.open) dlg.close();
    } catch {
      // already closed
    }
    dlg.remove();
    opts.onClose();
  };
  x.addEventListener("click", close);
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) close();
  });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });
  document.body.append(dlg);
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute("open", "");
  }
  return { dlg, body, foot, setTitle: (t) => void (title.textContent = t), close };
}
