import { el, icon } from "../../../ui/src/overlays/dom";
import { dashboardHostStrings as S } from "@kedalion/strings";
import { PANEL_ICONS } from "../kinds";

function open(dlg: HTMLDialogElement): void {
  document.body.append(dlg);
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute("open", "");
  }
}

function shut(dlg: HTMLDialogElement): void {
  try {
    dlg.close();
  } catch {
    dlg.removeAttribute("open");
  }
  dlg.remove();
}

function shell(title: string): { dlg: HTMLDialogElement; body: HTMLElement; foot: HTMLElement } {
  const dlg = el("dialog", "nc-dialog db-dialog", { "aria-label": title });
  const form = el("form", "", { method: "dialog" });
  const head = el("header", "nc-dialog-head");
  head.append(el("h2", "", {}, title));
  const body = el("div", "nc-dialog-body");
  const foot = el("footer", "nc-dialog-foot");
  form.append(head, body, foot);
  dlg.append(form);
  form.addEventListener("submit", (e) => e.preventDefault());
  return { dlg, body, foot };
}

const btn = (label: string, variant?: string): HTMLButtonElement => {
  const b = el("button", "nc-btn", { type: "button", ...(variant ? { "data-variant": variant } : {}) }, label);
  return b;
};

export interface PromptOptions {
  title: string;
  body?: string;
  value: string;
  max: number;
  ok: string;
  label?: string;
  /** Returns an error text, or "" when the value is fine. */
  validate?: (v: string) => string;
}

/** Name prompt: resolves to the trimmed text, or `undefined` on cancel. */
export function promptText(o: PromptOptions): Promise<string | undefined> {
  return new Promise((resolve) => {
    const { dlg, body, foot } = shell(o.title);
    if (o.body) body.append(el("p", "", {}, o.body));
    const input = el("input", "nc-input", { type: "text", maxlength: String(o.max), "aria-label": o.label ?? o.title });
    input.value = o.value;
    const err = el("small", "db-dialog-err", { role: "alert" });
    body.append(input, err);
    const cancel = btn(S.cancel);
    const ok = btn(o.ok, "primary");
    foot.append(cancel, ok);
    let done = false;
    const finish = (v: string | undefined): void => {
      if (done) return;
      done = true;
      shut(dlg);
      resolve(v);
    };
    const submit = (): void => {
      const v = input.value.trim();
      const e = o.validate?.(v) ?? "";
      if (e) {
        err.textContent = e;
        return;
      }
      finish(v);
    };
    cancel.addEventListener("click", () => finish(undefined));
    ok.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    dlg.addEventListener("close", () => finish(undefined));
    dlg.addEventListener("cancel", () => finish(undefined));
    open(dlg);
    input.focus();
  });
}

/** Icon picker: resolves to an icon name, `""` for the kind's default, or `undefined` on cancel. */
export function pickIcon(current: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const { dlg, body, foot } = shell(S.iconTitle);
    const wrap = el("div", "db-icons", { role: "radiogroup", "aria-label": S.iconTitle });
    const def = el("button", "nc-btn", { type: "button", "data-ic": "", ...(!current ? { "data-variant": "primary" } : {}) }, S.iconDefault);
    wrap.append(def);
    for (const name of PANEL_ICONS) {
      const b = el("button", "nc-btn", {
        type: "button",
        "data-icon": "",
        "data-ic": name,
        "aria-label": name,
        title: name,
        ...(current === name ? { "data-variant": "primary" } : {}),
      });
      b.append(icon(name));
      wrap.append(b);
    }
    body.append(wrap);
    const cancel = btn(S.cancel);
    foot.append(cancel);
    let done = false;
    const finish = (v: string | undefined): void => {
      if (done) return;
      done = true;
      shut(dlg);
      resolve(v);
    };
    wrap.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest("[data-ic]");
      if (b) finish(b.getAttribute("data-ic") ?? "");
    });
    cancel.addEventListener("click", () => finish(undefined));
    dlg.addEventListener("close", () => finish(undefined));
    dlg.addEventListener("cancel", () => finish(undefined));
    open(dlg);
  });
}
