import type { ConfirmOptions, ConfirmResult } from "../core/services";
import { overlaysStrings as S } from "../strings/overlays";
import { el, iconButton } from "./dom";

export type Question = {
  title: string;
  message: string;
  ok?: string;
  cancel?: string;
  danger?: boolean;
  input?: "passphrase";
  alt?: { label: string; danger?: boolean };
  required?: boolean;
  quit?: boolean;
};

type Item = { id: string; q: Question; done(r: ConfirmResult): void };

export type ConfirmHost = {
  /** A question of the page's own code. */
  ask(opts: ConfirmOptions): Promise<ConfirmResult>;
  /** A server question (`ui.confirm`); `done` gets the page's answer. */
  show(id: string, q: Question, done: (r: ConfirmResult) => void): void;
  /** The server withdrew a question: it closes, or leaves the queue, without an answer. */
  withdraw(id: string): void;
  active(): string | undefined;
  destroy(): void;
};

let seq = 0;

export function createConfirm(root: HTMLElement): ConfirmHost {
  const queue: Item[] = [];
  let current: { item: Item; dlg: HTMLDialogElement } | undefined;

  function close(dlg: HTMLDialogElement): void {
    try {
      if (dlg.open) dlg.close();
    } catch {
      // already closed
    }
    dlg.remove();
  }

  function finish(item: Item, r: ConfirmResult): void {
    if (!current || current.item !== item) return;
    const dlg = current.dlg;
    current = undefined;
    close(dlg);
    item.done(r);
    pump();
  }

  function render(item: Item): HTMLDialogElement {
    const q = item.q;
    const dlg = el("dialog", "nc-dialog", { "data-size": "sm", "aria-labelledby": `ov-t-${item.id}`, "aria-describedby": `ov-d-${item.id}` });
    const form = el("form", "", { method: "dialog" });
    const head = el("header", "nc-dialog-head");
    head.append(el("h2", "", { id: `ov-t-${item.id}` }, q.title));
    if (!q.required) {
      const x = iconButton("x", S.close);
      x.addEventListener("click", () => finish(item, { ok: false }));
      head.append(x);
    }
    const body = el("div", "nc-dialog-body");
    body.append(el("p", "ov-message", { id: `ov-d-${item.id}` }, q.message));
    let input: HTMLInputElement | undefined;
    if (q.input === "passphrase") {
      const field = el("div", "nc-field");
      input = el("input", "nc-input", { type: "password", autocomplete: "off", "aria-label": S.passphrase, placeholder: S.passphrase });
      field.append(input);
      body.append(field);
    }
    const foot = el("footer", "nc-dialog-foot");
    const cancel = el("button", "nc-btn", { type: "button", "data-act": "cancel" }, q.cancel ?? S.cancel);
    cancel.addEventListener("click", () => finish(item, { ok: false }));
    foot.append(cancel);
    if (q.alt) {
      const alt = el("button", "nc-btn", { type: "button", "data-act": "alt" }, q.alt.label);
      if (q.alt.danger) alt.dataset.variant = "danger";
      alt.addEventListener("click", () => finish(item, { ok: true, choice: "alt" }));
      foot.append(alt);
    }
    const ok = el("button", "nc-btn", { type: "submit", "data-act": "ok", "data-variant": q.danger ? "danger" : "primary" }, q.ok ?? S.ok);
    if (input) {
      const inp = input;
      ok.disabled = true;
      inp.addEventListener("input", () => {
        ok.disabled = inp.value === "";
      });
    }
    foot.append(ok);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      finish(item, input ? { ok: true, value: input.value } : { ok: true });
    });
    form.append(head, body, foot);
    dlg.append(form);
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (!q.required) finish(item, { ok: false });
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg && !q.required) finish(item, { ok: false });
    });
    dlg.dataset.focus = q.danger ? "cancel" : input ? "input" : "ok";
    return dlg;
  }

  function pump(): void {
    if (current) return;
    const item = queue.shift();
    if (!item) return;
    const dlg = render(item);
    current = { item, dlg };
    root.append(dlg);
    try {
      dlg.showModal();
    } catch {
      dlg.setAttribute("open", "");
    }
    const target = dlg.dataset.focus === "cancel" ? '[data-act="cancel"]' : dlg.dataset.focus === "input" ? "input" : '[data-act="ok"]';
    dlg.querySelector<HTMLElement>(target)?.focus();
  }

  function enqueue(item: Item): void {
    if (item.q.quit) queue.unshift(item);
    else queue.push(item);
    pump();
  }

  return {
    ask(opts) {
      return new Promise<ConfirmResult>((resolve) => {
        const id = `local-${++seq}`;
        const q: Question = {
          title: opts.title,
          message: opts.message,
          ok: opts.ok,
          danger: opts.danger,
          input: opts.input,
          required: opts.required,
          alt: opts.alt ? { label: opts.alt } : undefined,
        };
        enqueue({ id, q, done: resolve });
      });
    },
    show(id, q, done) {
      const item: Item = { id, q, done };
      queue.unshift(item);
      pump();
    },
    withdraw(id) {
      if (current?.item.id === id) {
        const { dlg } = current;
        current = undefined;
        close(dlg);
        pump();
        return;
      }
      const i = queue.findIndex((x) => x.id === id);
      if (i >= 0) queue.splice(i, 1);
    },
    active: () => current?.item.id,
    destroy() {
      queue.length = 0;
      if (current) {
        const { dlg, item } = current;
        current = undefined;
        close(dlg);
        item.done({ ok: false });
      }
    },
  };
}
