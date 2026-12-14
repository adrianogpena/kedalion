/** "Compare" of the conflict banners: the file on disk against the draft, in a dialog. */
import { html } from "@kedalion/nocturne/escaping.js";
import { createDiff, type Diff, type DiffMode } from "../../../editor/src/diff";
import { resolveLanguage } from "../../../editor/src/languages";
import { baseName } from "../actions/paths";
import { type Association, languageFor } from "../model/kinds";
import { toEditor } from "../model/save-text";
import { diffStrings } from "../strings/diff";
import { hostStrings as S } from "../strings/host";
import type { FileRef, StateDeps } from "../types";

/** Returns the close. */
export function openCompare(doc: Document, deps: Pick<StateDeps, "call" | "setting">, ref: FileRef, draft: string): () => void {
  const name = baseName(ref.path);
  const dialog = doc.createElement("dialog");
  dialog.className = "nc-dialog ex-compare";
  dialog.setAttribute("aria-label", S.compareTitle(name));
  dialog.innerHTML = String(html`<header><h2>${S.compareTitle(name)}</h2><span>${S.disk} ↔ ${S.draft}</span>
    <button type="button" class="nc-btn" data-size="sm">${S.close}</button></header><div class="ex-compare-body"></div>`);
  doc.body.append(dialog);
  const body = dialog.querySelector<HTMLElement>(".ex-compare-body")!;
  let diff: Diff | undefined;
  let closed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    diff?.destroy();
    if (dialog.open) dialog.close();
    dialog.remove();
  }

  dialog.querySelector("button")!.addEventListener("click", close);
  dialog.addEventListener("close", close);
  dialog.showModal();

  deps.call("files.read", { root: ref.project, path: ref.path }).then(
    (read) => {
      if (closed) return;
      if ("binary" in read) return void (body.textContent = diffStrings.compareBinary);
      diff = createDiff(body, {
        before: toEditor(read.text),
        after: toEditor(draft),
        language: resolveLanguage(languageFor(name, deps.setting<Association[] | undefined>("explorer.fileAssociations"), draft)),
        mode: deps.setting<DiffMode | undefined>("explorer.diffMode") ?? "inline",
      });
    },
    (error: unknown) => {
      if (!closed) body.textContent = error instanceof Error ? error.message : String(error);
    },
  );
  return close;
}
