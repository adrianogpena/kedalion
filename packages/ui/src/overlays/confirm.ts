import type { ConfirmOptions, ConfirmResult } from "../core/services";
import { uiOverlaysStrings as S } from "@kedalion/strings";
import { el, iconButton } from "./dom";

export type Question = {
  title: string;
  message: string;
  ok?: string;
  cancel?: string;
  noCancel?: boolean;
  extra?: HTMLElement;
  danger?: boolean;
  input?: ConfirmOptions["input"];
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
    const preview = typeof q.input === "object" && q.input.multiline === true;
    const dlg = el("dialog", preview ? "nc-dialog ov-wide" : "nc-dialog", { "data-size": preview ? "lg" : "sm", "aria-labelledby": `ov-t-${item.id}`, "aria-describedby": `ov-d-${item.id}` });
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
    if (q.extra) body.append(q.extra);
    let input: HTMLInputElement | HTMLTextAreaElement | undefined;
    let mayBeEmpty = false;
    let repeat: HTMLInputElement | undefined;
    const differ = el("span", "nc-field-error", { role: "alert" });
    const password = (label: string): HTMLInputElement => {
      const field = el("div", "nc-field");
      const inp = el("input", "nc-input", { type: "password", autocomplete: "off", "aria-label": label, placeholder: label });
      field.append(inp);
      body.append(field);
      return inp;
    };
    if (q.input === "passphrase") {
      input = password(S.passphrase);
    } else if (q.input === "newPassphrase") {
      input = password(S.passphrase);
      repeat = password(S.repeatPassphrase);
      body.append(differ);
    } else if (q.input) {
      const field = el("div", "nc-field");
      const inputId = `ov-i-${item.id}`;
      // A multi-line field is a preview (paste): 8-20 rows by its text, no wrap.
      const rows = Math.min(20, Math.max(8, (q.input.value ?? "").split("\n").length));
      input = q.input.multiline ? el("textarea", "nc-input", { rows: String(rows), wrap: "off" }) : el("input", "nc-input", { type: "text" });
      input.id = inputId;
      input.setAttribute("autocomplete", "off");
      input.value = q.input.value ?? "";
      if (q.input.label) field.append(el("label", "", { for: inputId }, q.input.label));
      else input.setAttribute("aria-labelledby", `ov-t-${item.id}`);
      field.append(input);
      body.append(field);
      mayBeEmpty = q.input.required === false;
    }
    const foot = el("footer", "nc-dialog-foot");
    if (preview) foot.append(el("span", "ov-keyhint", {}, S.acceptKey(q.ok ?? S.ok)));
    const cancel = el("button", "nc-btn", { type: "button", "data-act": "cancel" }, q.cancel ?? S.cancel);
    cancel.addEventListener("click", () => finish(item, { ok: false }));
    if (!q.noCancel) foot.append(cancel);
    if (q.alt) {
      const alt = el("button", "nc-btn", { type: "button", "data-act": "alt" }, q.alt.label);
      if (q.alt.danger) alt.dataset.variant = "danger";
      alt.addEventListener("click", () => finish(item, { ok: true, choice: "alt", ...(input ? { value: input.value } : {}) }));
      foot.append(alt);
    }
    const ok = el("button", "nc-btn", { type: "submit", "data-act": "ok", "data-variant": q.danger ? "danger" : "primary" }, q.ok ?? S.ok);
    if (input && !mayBeEmpty) {
      const inp = input;
      const check = (): void => {
        ok.disabled = inp.value === "" || repeat?.value === "";
        differ.textContent = "";
      };
      check();
      inp.addEventListener("input", check);
      repeat?.addEventListener("input", check);
    }
    foot.append(ok);
    const accept = (): void => {
      if (ok.disabled) return;
      if (repeat && repeat.value !== input?.value) {
        differ.textContent = S.passphrasesDiffer;
        return;
      }
      finish(item, input ? { ok: true, value: input.value } : { ok: true });
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      accept();
    });
    if (typeof q.input === "object" && q.input.multiline) {
      input?.addEventListener("keydown", (ev) => {
        const e = ev as KeyboardEvent;
        if (e.key !== "Enter" || !e.ctrlKey) return;
        e.preventDefault();
        accept();
      });
    }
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
    const target = dlg.dataset.focus === "cancel" ? '[data-act="cancel"]' : dlg.dataset.focus === "input" ? ".nc-input" : '[data-act="ok"]';
    const focused = dlg.querySelector<HTMLElement>(target);
    focused?.focus();
    if (dlg.dataset.focus === "input" && !dlg.classList.contains("ov-wide")) (focused as HTMLInputElement).select();
  }

  function enqueue(item: Item): void {
    if (item.q.quit) queue.unshift(item);
    else queue.push(item);
    pump();
  }

  function withdraw(id: string): void {
    if (current?.item.id === id) {
      const { dlg } = current;
      current = undefined;
      close(dlg);
      pump();
      return;
    }
    const i = queue.findIndex((x) => x.id === id);
    if (i >= 0) queue.splice(i, 1);
  }

  return {
    ask(opts) {
      return new Promise<ConfirmResult>((resolve) => {
        const { signal } = opts;
        if (signal?.aborted) return resolve({ ok: false });
        const id = `local-${++seq}`;
        const q: Question = {
          title: opts.title,
          message: opts.message,
          ok: opts.ok,
          cancel: opts.cancel,
          ...(opts.noCancel ? { noCancel: true } : {}),
          ...(opts.extra ? { extra: opts.extra } : {}),
          danger: opts.danger,
          input: opts.input,
          required: opts.required,
          alt: typeof opts.alt === "string" ? { label: opts.alt } : opts.alt,
        };
        const onAbort = (): void => {
          withdraw(id);
          resolve({ ok: false });
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        enqueue({
          id,
          q,
          done: (r) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(r);
          },
        });
      });
    },
    show(id, q, done) {
      const item: Item = { id, q, done };
      queue.unshift(item);
      pump();
    },
    withdraw,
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
