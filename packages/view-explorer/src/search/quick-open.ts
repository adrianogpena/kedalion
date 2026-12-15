/** Quick open (Ctrl+P): the files of the shown projects over the name index, on Nocturne's command palette. */
import { commandPalette } from "@kedalion/nocturne/command-palette.js";
import { html } from "@kedalion/nocturne/escaping.js";
import { baseName } from "../actions/paths";
import type { Recent } from "../nav";
import { shownTrees } from "../sidebar/model";
import { explorerSearchStrings as S } from "@kedalion/strings";
import type { ExplorerState } from "../types";
import { type Candidate, candidateKey, rankFiles } from "./rank";
import "./search.css";

const LIMIT = 60;

export interface QuickOpen {
  open(): void;
  close(): void;
  destroy(): void;
}

export function createQuickOpen(state: ExplorerState, opts: { recent: Pick<Recent, "list"> }): QuickOpen {
  const { ui, names, projects, workspace } = state;
  let shown: { dialog: HTMLDialogElement; stop(): void } | undefined;

  function close(): void {
    const at = shown;
    if (!at) return;
    shown = undefined;
    at.stop();
    if (at.dialog.open) at.dialog.close();
    at.dialog.remove();
  }

  function open(): void {
    if (shown) {
      shown.dialog.querySelector("input")!.select();
      return;
    }
    const doc = document;
    const dialog = doc.createElement("dialog");
    dialog.className = "nc-dialog nc-palette ex-qo";
    dialog.setAttribute("aria-label", S.quickTitle);
    dialog.innerHTML = String(html`<form method="dialog">
      <div class="nc-palette-find"><svg class="nc-icon" aria-hidden="true"><use href="#i-search"/></svg>
        <input id="ex-qo-q" type="text" role="combobox" aria-expanded="true" aria-controls="ex-qo-list" aria-autocomplete="list" aria-label="${S.quickLabel}" placeholder="${S.quickPlaceholder}" autocomplete="off" spellcheck="false"></div>
      <ul class="nc-palette-list" id="ex-qo-list" role="listbox" aria-label="${S.files}"></ul>
      <p class="nc-palette-note" role="status"></p>
    </form>`);
    doc.body.append(dialog);

    const ids = shownTrees(ui.state.get(), projects.list.get());
    let items: Candidate[] = [];
    let loading = false;
    let error: string | undefined;

    function collect(): void {
      const recent = opts.recent.list.get();
      items = [];
      loading = false;
      error = undefined;
      for (const project of ids) {
        const list = names.of(project).get();
        loading ||= list.loading;
        error ??= list.error;
        if (list.at) {
          for (const e of list.entries) if (e.kind === "file") items.push({ project, path: e.path });
        } else {
          // Until the names arrive, the recent files are all there is.
          for (const ref of recent) if (ref.project === project) items.push(ref);
        }
      }
    }

    collect();
    const palette = commandPalette({
      dialog,
      input: dialog.querySelector("input"),
      list: dialog.querySelector("ul"),
      note: dialog.querySelector("p"),
      commands: () => items,
      filter: (found: Candidate[], q: string) => rankFiles(found, q, opts.recent.list.get().map(candidateKey), LIMIT),
      row: (c: Candidate) =>
        html`<span>${baseName(c.path)} <small>${ids.length > 1 ? `${projects.get(c.project)?.name ?? c.project} · ` : ""}${c.path}</small></span>`,
      notice: (count: number) => (count ? S.count(count, count === LIMIT) : loading ? S.loading : (error ?? S.noMatch)),
      run: (c: Candidate, e: KeyboardEvent | MouseEvent) => {
        close();
        workspace.openFile({ project: c.project, path: c.path }, { side: e.ctrlKey || e.metaKey });
      },
    });

    const stops = ids.map((id) =>
      names.of(id).subscribe(() => {
        collect();
        palette.refresh();
      }),
    );
    dialog.addEventListener("close", () => close());
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) close();
    });
    shown = {
      dialog,
      stop: () => {
        for (const stop of stops) stop();
      },
    };
    palette.show();
    for (const id of ids) void names.ensure(id);
  }

  return { open, close, destroy: close };
}
