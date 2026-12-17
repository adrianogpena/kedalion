import { uiCoreStrings as coreStrings } from "@kedalion/strings";

export type Action = { label: string; run: () => void };
/** `progress` needs a `key`: no timeout and a bar, moving while `total` is unknown. */
export type ToastOptions = { key?: string; level: "info" | "error"; text: string; action?: Action; progress?: { done?: number; total?: number } };
/** `required` (default true) keeps OK disabled while the text is empty. */
export type TextInput = { value?: string; multiline?: boolean; label?: string; required?: boolean };
export type ConfirmOptions = {
  title: string;
  message: string;
  ok?: string;
  okKey?: string;
  danger?: boolean;
  /** A masked passphrase field, two of them that must match (`newPassphrase`), or an editable text whose result is `value`. */
  input?: "passphrase" | "newPassphrase" | TextInput;
  cancel?: string;
  /** No Cancel button; the close button and Esc still dismiss without an answer. */
  noCancel?: boolean;
  /** Content shown under the message (page-side questions only). */
  extra?: HTMLElement;
  alt?: string | { label: string; danger?: boolean };
  required?: boolean;
  /** Abort withdraws the question, shown or queued; it resolves `{ok: false}`. */
  signal?: AbortSignal;
};
export type ConfirmResult = { ok: boolean; value?: string; choice?: "alt" };
/** `extensions` without the dot; empty matches every file ("All files"). */
export type FileFilter = { label: string; extensions: string[] };
export type FileOptions = {
  mode: "open" | "save" | "folder";
  purpose?: string;
  start?: string;
  title?: string;
  /** Label of the name field in folder mode (default "Folder name (optional)"). */
  nameLabel?: string;
  /** Folder mode: the name field is a free project name, not a sub-folder; the typed name (or the folder name) is passed here when a folder is chosen. */
  onProjectName?(name: string): void;
  /** Default file name in save mode; its base name is selected. */
  name?: string;
  filters?: FileFilter[];
};

export type Notify = {
  toast(opts: ToastOptions): void;
  dismissToast?(key: string): void;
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

export const notify: Required<Notify> = {
  toast(opts) {
    if (slots.notify) slots.notify.toast(opts);
    else missing("notify.toast");
  },
  dismissToast(key) {
    if (slots.notify) slots.notify.dismissToast?.(key);
    else missing("notify.dismissToast");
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
