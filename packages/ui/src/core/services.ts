import { coreStrings } from "../strings/core";

export type Action = { label: string; run: () => void };
export type ToastOptions = { key?: string; level: "info" | "error"; text: string; action?: Action };
/** `required` (default true) keeps OK disabled while the text is empty. */
export type TextInput = { value?: string; multiline?: boolean; label?: string; required?: boolean };
export type ConfirmOptions = {
  title: string;
  message: string;
  ok?: string;
  okKey?: string;
  danger?: boolean;
  /** A masked passphrase field, or an editable text whose result is `value`. */
  input?: "passphrase" | TextInput;
  cancel?: string;
  alt?: string | { label: string; danger?: boolean };
  required?: boolean;
  /** Abort withdraws the question, shown or queued; it resolves `{ok: false}`. */
  signal?: AbortSignal;
};
export type ConfirmResult = { ok: boolean; value?: string; choice?: "alt" };
export type FileOptions = { mode: "open" | "save" | "folder"; purpose?: string; start?: string; title?: string };

export type Notify = {
  toast(opts: ToastOptions): void;
  notice(text: string): void;
  errorBar(key: string, text: string | undefined, action?: Action): void;
};
export type Ask = {
  confirm(opts: ConfirmOptions): Promise<ConfirmResult>;
  file(opts: FileOptions): Promise<string | undefined>;
};

const slots: { notify?: Notify; ask?: Ask } = {};

function missing(what: string): void {
  console.warn(`${coreStrings.notProvided} (${what})`);
}

export const notify: Notify = {
  toast(opts) {
    if (slots.notify) slots.notify.toast(opts);
    else missing("notify.toast");
  },
  notice(text) {
    if (slots.notify) slots.notify.notice(text);
    else missing("notify.notice");
  },
  errorBar(key, text, action) {
    if (slots.notify) slots.notify.errorBar(key, text, action);
    else missing("notify.errorBar");
  },
};

export const ask: Ask = {
  async confirm(opts) {
    if (slots.ask) return slots.ask.confirm(opts);
    missing("ask.confirm");
    return { ok: false };
  },
  async file(opts) {
    if (slots.ask) return slots.ask.file(opts);
    missing("ask.file");
    return undefined;
  },
};

export function provide(name: "notify", impl: Notify): void;
export function provide(name: "ask", impl: Ask): void;
export function provide(name: "notify" | "ask", impl: Notify | Ask): void {
  if (name === "notify") slots.notify = impl as Notify;
  else slots.ask = impl as Ask;
}
