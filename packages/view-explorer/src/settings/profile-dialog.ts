/** The Add/Edit profile dialog. It lives on the document, so a redraw of the settings page leaves it open. */
import { SHELL_NAMES, isShellId, type TerminalProfile } from "../../../contract/src/terminal-protocol";
import { explorerTerminalSettingsStrings as S } from "@kedalion/strings";
import { button, h, select } from "./dom";
import { formOf, profileOf, type ProfileForm } from "./profile-form";

export interface ProfileDialogOptions {
  list: TerminalProfile[];
  old?: TerminalProfile;
  /** Shell ids found on this machine. */
  shells: string[];
  /** Saves the new list; resolves to the reason when it was refused. */
  save(next: TerminalProfile[]): Promise<string | undefined>;
}

export const shellName = (id: string): string => (SHELL_NAMES as Record<string, string | undefined>)[id] ?? id;

export function openProfileDialog(doc: Document, opts: ProfileDialogOptions): void {
  const { old, list } = opts;
  const f = formOf(old);
  const title = old ? S.editTitle(old.id) : S.addTitle;
  const dlg = h(doc, "dialog", { class: "nc-dialog ex-profile-dialog", "data-size": "sm", "aria-label": title });
  const x = button(doc, "", { "data-icon": "", "data-variant": "quiet", "data-size": "sm", "aria-label": S.close });
  x.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg>';
  const body = h(doc, "div", { class: "nc-dialog-body" });
  const error = h(doc, "span", { class: "nc-field-error", role: "alert" });

  const field = (key: keyof typeof S.fields, control: HTMLElement, hint = "") =>
    h(
      doc,
      "div",
      { class: "nc-field" },
      h(doc, "label", { for: `pf-${key}` }, S.fields[key]),
      control,
      ...(hint ? [h(doc, "span", { class: "nc-field-hint" }, hint)] : []),
    );
  const input = (key: "id" | "name" | "command" | "args" | "cwd" | "icon", max?: number) => {
    const el = h(doc, "input", { class: "nc-input", id: `pf-${key}`, spellcheck: "false", ...(max ? { maxlength: String(max) } : {}) });
    el.value = f[key];
    el.addEventListener("input", () => {
      f[key] = el.value;
      if (key === "id") sync();
    });
    return el;
  };

  const id = input("id", 64);
  if (old) id.readOnly = true;
  const shells = [...new Set(["custom", ...opts.shells.filter((s) => s !== "auto"), f.shell])];
  const [shellWrap, shell] = select(
    doc,
    { id: "pf-shell" },
    shells.map((s): [string, string] => [s, s === "custom" ? S.customCommand : shellName(s)]),
    f.shell,
  );
  const commandField = field("command", input("command", 1024), S.hints.command);
  const shellField = field("shell", shellWrap);
  shell.addEventListener("change", () => {
    f.shell = shell.value;
    sync();
  });

  const env = h(doc, "textarea", { class: "nc-input", id: "pf-env", rows: "3", spellcheck: "false" });
  env.value = f.env;
  env.addEventListener("input", () => (f.env = env.value));
  const [siWrap, si] = select(
    doc,
    { id: "pf-shellIntegration" },
    [["", S.follow], ["true", S.on], ["false", S.off]],
    f.shellIntegration,
  );
  si.addEventListener("change", () => (f.shellIntegration = si.value as ProfileForm["shellIntegration"]));
  const hidden = h(doc, "input", { type: "checkbox" });
  hidden.checked = f.hidden;
  hidden.addEventListener("change", () => (f.hidden = hidden.checked));

  /** A built-in id fixes the shell. */
  function sync(): void {
    const builtin = isShellId(f.id.trim());
    shellField.hidden = builtin;
    commandField.hidden = builtin || f.shell !== "custom";
  }

  body.append(
    field("id", id, S.hints.id),
    field("name", input("name", 80)),
    shellField,
    commandField,
    field("args", input("args"), S.hints.args),
    field("env", env, S.hints.env),
    field("cwd", input("cwd", 1024)),
    field("icon", input("icon", 64)),
    field("shellIntegration", siWrap),
    h(doc, "label", { class: "nc-check" }, hidden, ` ${S.fields.hidden}`),
    error,
  );
  sync();

  const close = (): void => {
    if (dlg.open) dlg.close();
    dlg.remove();
  };
  const cancel = button(doc, S.cancel);
  const save = button(doc, S.save, { "data-variant": "primary" });
  x.addEventListener("click", close);
  cancel.addEventListener("click", close);
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  save.addEventListener("click", () => {
    const r = profileOf(f, list, old);
    if (!r.ok) {
      error.textContent = r.error;
      return;
    }
    error.textContent = "";
    save.disabled = true;
    const next = old ? list.map((p) => (p.id === old.id ? r.profile : p)) : [...list, r.profile];
    void opts.save(next).then((why) => {
      save.disabled = false;
      if (why === undefined) close();
      else error.textContent = why;
    });
  });

  dlg.append(
    h(doc, "header", { class: "nc-dialog-head" }, h(doc, "h2", {}, title), x),
    body,
    h(doc, "footer", { class: "nc-dialog-foot" }, cancel, save),
  );
  doc.body.append(dlg);
  dlg.showModal();
}
