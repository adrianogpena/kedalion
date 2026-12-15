import { loadUiState, saveUiState } from "../../../../ui/src/core/ui-state";
import { dashboardTicketsStrings as S } from "@kedalion/strings";

type Kid = Node | string | false | null | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const kid of kids) if (kid !== false && kid != null && kid !== "") el.append(kid);
  return el;
}

export const chip = (text: string, tone = ""): HTMLElement => h("span", { class: tone ? `nc-chip nc-tone-${tone}` : "nc-chip" }, text);

export function iconChip(icon: string, text: string, tone = "", attrs: Record<string, string> = {}): HTMLElement {
  const el = h("span", { class: tone ? `nc-chip nc-tone-${tone}` : "nc-chip", ...attrs });
  el.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
  el.append(text);
  return el;
}

export const clear = (el: Element): void => {
  while (el.firstChild) el.removeChild(el.firstChild);
};

export function btn(label: string, attrs: Record<string, string> = {}, onClick?: (e: MouseEvent) => void): HTMLButtonElement {
  const b = h("button", { type: "button", class: "nc-btn", "data-size": "sm", ...attrs }, label);
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

export const errText = (e: unknown, fallback: string = S.failed): string => (e instanceof Error && e.message ? e.message : fallback);

export const errCode = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? "");

const UI_KEY = "kedalion.dashboard.ui";
type UiState = Record<string, unknown> & { ticketFolds?: Record<string, boolean> };

let foldCache: Record<string, boolean> | undefined;

export async function loadFolds(): Promise<Record<string, boolean>> {
  if (foldCache) return foldCache;
  const s = await loadUiState<UiState>(UI_KEY).catch(() => undefined);
  const raw = s?.ticketFolds;
  const out: Record<string, boolean> = {};
  if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) if (typeof v === "boolean") out[k] = v;
  foldCache = out;
  return out;
}

export async function saveFold(id: string, open: boolean): Promise<void> {
  const folds = { ...(await loadFolds()), [id]: open };
  foldCache = folds;
  const s = (await loadUiState<UiState>(UI_KEY).catch(() => undefined)) ?? {};
  saveUiState(UI_KEY, { ...s, ticketFolds: folds });
}

export function resetFoldCache(): void {
  foldCache = undefined;
}

/** A `details` whose open state persists in ui-state `ticketFolds`. */
export function fold(id: string, title: string, folds: Record<string, boolean>, dflt: boolean, ...body: Kid[]): HTMLElement {
  const d = h("details", { class: "tk-fold", "data-fold": id }, h("summary", {}, title), h("div", { class: "tk-fold-body" }, ...body));
  if (folds[id] ?? dflt) d.setAttribute("open", "");
  d.addEventListener("toggle", () => void saveFold(id, d.hasAttribute("open")));
  return d;
}

export interface Dlg {
  body: HTMLElement;
  foot: HTMLElement;
  close(): void;
}

/** A Nocturne dialog shell opened modally. */
export function dialog(title: string, onClose: () => void = () => {}): Dlg {
  const dlg = h("dialog", { class: "nc-dialog", "aria-label": title });
  const x = h("button", { type: "button", class: "nc-btn", "data-icon": "", "data-variant": "quiet", "data-size": "sm", "aria-label": S.close });
  x.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
  const body = h("div", { class: "nc-dialog-body" });
  const foot = h("footer", { class: "nc-dialog-foot" });
  dlg.append(h("header", { class: "nc-dialog-head" }, h("h2", {}, title), x), body, foot);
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
    onClose();
  };
  x.addEventListener("click", close);
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") {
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
  return { body, foot, close };
}

/** Dialog with Cancel and a primary button; `run` returns an error text to keep the dialog open, or nothing to close it. */
export function form(title: string, label: string, fields: HTMLElement[], run: () => Promise<string | void> | string | void, danger = false): Dlg {
  const d = dialog(title);
  const err = h("p", { class: "tk-err", role: "alert" });
  d.body.append(h("div", { class: "tk-form" }, ...fields, err));
  const ok = btn(label, { "data-variant": danger ? "danger" : "primary", "data-ok": "" }, () => {
    void (async () => {
      try {
        const msg = await run();
        if (msg) err.textContent = msg;
        else d.close();
      } catch (e) {
        err.textContent = errText(e);
      }
    })();
  });
  d.foot.append(btn(S.cancel, { "data-variant": "quiet" }, () => d.close()), ok);
  return d;
}

export function field(id: string, label: string, control: HTMLElement, hintText = ""): HTMLElement {
  return h("div", { class: "tk-field" }, h("label", { for: id }, label), control, hintText && h("small", { class: "tk-faint" }, hintText));
}

export function ago(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  const min = 60_000;
  if (diff < min) return "now";
  if (diff < 60 * min) return `${Math.floor(diff / min)} min`;
  if (diff < 24 * 60 * min) return `${Math.floor(diff / (60 * min))} h`;
  return `${Math.floor(diff / (24 * 60 * min))} d`;
}
