/** The add and edit dialog of a project: a name and a folder chosen with Browse (explorer.md L76). */
import type { Project } from "@kedalion/contract/explorer";
import { html } from "@kedalion/nocturne/escaping.js";
import type { Ask } from "../../../ui/src/core/services";
import { explorerSidebarStrings as S } from "@kedalion/strings";
import type { Projects } from "../types";

const MAX_NAME = 80;

/** Browse first, then creates the project: named as typed in the dialog's name field, else after the folder. */
export async function addProjectByBrowsing(ask: Pick<Ask, "file">, projects: Pick<Projects, "create">): Promise<Project | undefined> {
  let name = "";
  const path = await ask.file({ mode: "folder", purpose: "project-folder", title: S.pickTitle, nameLabel: S.pickNameOptional, onProjectName: (n) => (name = n) });
  if (!path) return undefined;
  name = name.trim() || (path.split(/[\\/]/).filter(Boolean).at(-1) ?? "");
  if (!name || name.length > MAX_NAME) throw new Error(S.badName);
  return projects.create(name, path);
}

/** Resolves the saved project, or undefined when cancelled. */
export function projectForm(doc: Document, ask: Pick<Ask, "file">, projects: Pick<Projects, "create" | "update">, project?: Project): Promise<Project | undefined> {
  const dlg = doc.createElement("dialog");
  dlg.className = "nc-dialog";
  dlg.dataset.size = "sm";
  dlg.setAttribute("aria-labelledby", "ex-pf-title");
  dlg.innerHTML = String(html`<form method="dialog" novalidate>
    <header class="nc-dialog-head"><h2 id="ex-pf-title">${project ? S.editTitle : S.addTitle}</h2></header>
    <div class="nc-dialog-body ex-project-form">
      <div class="nc-field"><label for="ex-pf-name">${S.name}</label><input class="nc-input" id="ex-pf-name" autocomplete="off" value="${project?.name ?? ""}"></div>
      <div class="nc-field"><label for="ex-pf-path">${S.folder}</label><div class="ex-pf-folder"><input class="nc-input" id="ex-pf-path" readonly value="${project?.path ?? ""}"><button class="nc-btn" type="button" data-act="browse">${S.browse}</button></div></div>
      <small class="nc-field-error" role="alert" hidden></small>
    </div>
    <footer class="nc-dialog-foot"><button class="nc-btn" type="button" data-act="cancel">${S.cancel}</button><button class="nc-btn" type="submit" data-variant="primary">${project ? S.editOk : S.addOk}</button></footer>
  </form>`);
  const nameInput = dlg.querySelector<HTMLInputElement>("#ex-pf-name")!;
  const pathInput = dlg.querySelector<HTMLInputElement>("#ex-pf-path")!;
  const error = dlg.querySelector<HTMLElement>(".nc-field-error")!;
  const submit = dlg.querySelector<HTMLButtonElement>('[type="submit"]')!;

  return new Promise((resolve) => {
    let busy = false;
    const fail = (text: string) => {
      error.textContent = text;
      error.hidden = !text;
    };
    const finish = (saved?: Project) => {
      if (dlg.open && typeof dlg.close === "function") dlg.close();
      dlg.remove();
      resolve(saved);
    };
    const cancel = () => {
      if (!busy) finish();
    };

    async function browse(): Promise<void> {
      const path = await ask.file({ mode: "folder", purpose: "project-folder", title: S.pickTitle, nameLabel: S.pickNameOptional, start: pathInput.value || undefined });
      if (!path) return;
      pathInput.value = path;
      if (!nameInput.value.trim()) nameInput.value = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
      fail("");
    }

    async function save(): Promise<void> {
      const name = nameInput.value.trim();
      const path = pathInput.value;
      if (busy) return;
      if (!name || name.length > MAX_NAME) {
        nameInput.focus();
        return fail(S.badName);
      }
      if (!path) return fail(S.pickFirst);
      const patch = project && { ...(name !== project.name && { name }), ...(path !== project.path && { path }) };
      if (patch && !Object.keys(patch).length) return finish(project);
      busy = submit.disabled = true;
      try {
        finish(await (project ? projects.update(project.id, patch!) : projects.create(name, path)));
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        busy = submit.disabled = false;
      }
    }

    dlg.querySelector("form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      void save();
    });
    dlg.querySelector('[data-act="browse"]')!.addEventListener("click", () => void browse());
    dlg.querySelector('[data-act="cancel"]')!.addEventListener("click", cancel);
    dlg.addEventListener("cancel", (e) => {
      if (e.target !== dlg) return;
      e.preventDefault();
      cancel();
    });
    doc.body.append(dlg);
    try {
      dlg.showModal();
    } catch {
      dlg.setAttribute("open", "");
    }
    nameInput.focus();
    nameInput.select();
  });
}
