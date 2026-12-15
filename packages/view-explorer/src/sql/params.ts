/** The value dialog that opens before every run of text with `{n}` parameters (data-ui.md L65-82). */
import { openDialog } from "@kedalion/nocturne/dialog-and-stack.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import type { SqlParam } from "../../../lex/src/markers";
import { explorerStepsStrings as S } from "@kedalion/strings";

/** The values as typed, or undefined when cancelled. `signal` closes the dialog. */
export async function askParams(doc: Document, params: readonly SqlParam[], initial: Record<number, string>, signal?: AbortSignal): Promise<Record<number, string> | undefined> {
  if (signal?.aborted) return undefined;
  const holder = doc.createElement("div");
  render(
    holder,
    html`<dialog class="nc-dialog ex-params-dialog" data-size="sm" aria-label="${S.dialogTitle}"><form method="dialog">
      <header class="nc-dialog-head"><h2>${S.dialogTitle}</h2></header>
      <div class="nc-dialog-body"><p class="ex-dim">${S.dialogHint}</p>${params.map(
        (p, i) => html`<label class="nc-stack"><span><code>{${p.n}}</code> <span class="ex-dim">${p.unguarded === 0 ? S.optionalParam : S.requiredParam}</span></span>
          <input class="nc-input" data-n="${p.n}" autocomplete="off" spellcheck="false" ${i === 0 ? "autofocus" : ""}></label>`,
      )}</div>
      <footer class="nc-dialog-foot"><button type="button" class="nc-btn" data-close>${S.cancel}</button>
        <button class="nc-btn" data-variant="primary" value="run">${S.run}</button></footer></form></dialog>`,
  );
  const dialog = doc.body.appendChild(holder.firstElementChild as HTMLDialogElement);
  const inputs = [...dialog.querySelectorAll<HTMLInputElement>("input[data-n]")];
  for (const input of inputs) input.value = initial[Number(input.dataset.n)] ?? "";
  const abort = () => dialog.close("cancel");
  signal?.addEventListener("abort", abort);
  const done: Promise<string> = openDialog(dialog);
  inputs[0]?.select();
  const result = await done;
  signal?.removeEventListener("abort", abort);
  const values = { ...initial };
  for (const input of inputs) values[Number(input.dataset.n)] = input.value;
  dialog.remove();
  return result === "run" ? values : undefined;
}
