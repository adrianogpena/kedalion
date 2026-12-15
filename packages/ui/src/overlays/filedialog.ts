import { rpc, RpcError, type RouteShape } from "../core/rpc";
import type { FileOptions } from "../core/services";
import { uiOverlaysStrings as S } from "@kedalion/strings";
import { el, icon, iconButton } from "./dom";

export const FILE_CAP = 5000;

export type Entry = { name: string; kind: "dir" | "file" | "link"; size?: number; mtime?: number; hidden?: boolean };
export type Listing = { path: string; parent: string | null; entries: Entry[]; truncated?: boolean };
export type Places = { start: string; drives?: string[]; places?: (string | { id?: string; name?: string; path: string })[]; recents?: string[]; pinned?: string[] };

type Confirm = (opts: { title: string; message: string; ok?: string; danger?: boolean }) => Promise<{ ok: boolean }>;

const call = <T>(id: string, input: unknown): Promise<T> => rpc<RouteShape>(id, input) as Promise<T>;

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export function baseName(p: string): string {
  const t = p.replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
  return i >= 0 ? t.slice(i + 1) || t : t;
}

const dotted = (ext: string): string => `.${ext.replace(/^\*?\./, "").toLowerCase()}`;

/** True when `name` has one of the extensions; no extensions matches every name. */
function matches(name: string, extensions: string[]): boolean {
  const low = name.toLowerCase();
  return extensions.length === 0 || extensions.some((x) => low.endsWith(dotted(x)));
}

const errText =(e: unknown, fallback: string): string => (e instanceof RpcError ? e.message : fallback);

function sorted(entries: Entry[], foldersOnly: boolean): Entry[] {
  const list = entries.slice(0, FILE_CAP).filter((e) => !foldersOnly || e.kind === "dir");
  return list.sort((a, b) => {
    const da = a.kind === "dir" ? 0 : 1;
    const db = b.kind === "dir" ? 0 : 1;
    return da - db || a.name.localeCompare(b.name);
  });
}

/** Opens the in-app file dialog; resolves the picked path (already recorded with `dialog.commit`) or undefined. */
export function openFileDialog(root: HTMLElement, opts: FileOptions, confirm: Confirm): Promise<string | undefined> {
  const mode = opts.mode;
  return new Promise((resolve) => {
    let settled = false;
    let path = "";
    let selected = "";
    let busy = false;
    let listing: Listing | undefined;
    let pinnedPaths: string[] = [];
    let placesData: Places | undefined;
    const filters = mode === "folder" ? [] : (opts.filters ?? []);
    let filter = filters[0];

    const dlg = el("dialog", "nc-dialog ov-files", { "data-size": "lg", "aria-labelledby": "ov-file-title" });
    const form = el("form", "", { method: "dialog" });
    const head = el("header", "nc-dialog-head");
    const title = opts.title ?? (mode === "save" ? S.fileSave : mode === "folder" ? S.fileFolder : S.fileOpen);
    head.append(el("h2", "", { id: "ov-file-title" }, title));
    const closeBtn = iconButton("x", S.close);
    head.append(closeBtn);

    const body = el("div", "nc-dialog-body ov-files-body");
    const side = el("nav", "ov-files-side", { "aria-label": S.places });
    const main = el("div", "ov-files-main");
    const bar = el("div", "ov-files-bar");
    const up = el("button", "nc-btn", { type: "button", "data-act": "up" }, S.up);
    const pathInput = el("input", "nc-input", { type: "text", "aria-label": S.fileName, "data-role": "path", spellcheck: "false" });
    const mk = el("button", "nc-btn", { type: "button", "data-act": "mkdir" }, S.newFolder);
    const pin = el("button", "nc-btn", { type: "button", "data-act": "pin", "data-icon": "", "aria-pressed": "false", title: S.pinFolder, "aria-label": S.pinFolder });
    pin.append(icon("pin"));
    bar.append(up, pathInput, pin, mk);
    const mkRow = el("div", "ov-files-mk");
    mkRow.hidden = true;
    const mkInput = el("input", "nc-input", { type: "text", "aria-label": S.newFolder, "data-role": "mkname" });
    const mkGo = el("button", "nc-btn", { type: "button", "data-act": "mkgo" }, S.create);
    mkRow.append(mkInput, mkGo);
    const filterInput = el("input", "nc-input ov-files-find", { type: "search", placeholder: S.filterNames, "aria-label": S.filterNames, "data-role": "find", autocomplete: "off", spellcheck: "false" });
    const list = el("ul", "ov-files-list", { role: "listbox", "aria-label": title });
    const note = el("p", "ov-files-note");
    const error = el("p", "nc-field-error", { role: "alert" });
    error.hidden = true;
    main.append(bar, mkRow, filterInput, list, note, error);
    body.append(side, main);

    const foot = el("footer", "nc-dialog-foot");
    const nameInput = el("input", "nc-input ov-files-name", {
      type: "text",
      "aria-label": mode === "folder" ? (opts.nameLabel ?? S.folderName) : S.fileName,
      placeholder: mode === "folder" ? (opts.nameLabel ?? S.folderName) : S.fileName,
      "data-role": "name",
      spellcheck: "false",
    });
    if (mode === "open") nameInput.readOnly = true;
    if (mode === "save" && opts.name) nameInput.value = opts.name;
    const filterSelect = el("select", "nc-input ov-files-filter", { "aria-label": S.fileType, "data-role": "filter" });
    filters.forEach((f, i) => filterSelect.append(el("option", "", { value: String(i) }, f.label)));
    const cancel = el("button", "nc-btn", { type: "button", "data-act": "cancel" }, S.cancel);
    const okLabel = mode === "save" ? S.save : mode === "folder" ? S.choose : S.open;
    const ok = el("button", "nc-btn", { type: "submit", "data-act": "ok", "data-variant": "primary" }, okLabel);
    foot.append(nameInput, ...(filters.length > 1 ? [filterSelect] : []), cancel, ok);

    form.append(head, body, foot);
    dlg.append(form);

    function end(result: string | undefined): void {
      if (settled) return;
      settled = true;
      try {
        if (dlg.open) dlg.close();
      } catch {
        // already closed
      }
      dlg.remove();
      resolve(result);
    }

    function setError(text: string): void {
      error.textContent = text;
      error.hidden = !text;
    }

    function renderList(l: Listing): void {
      listing = l;
      list.replaceChildren();
      const all = sorted(l.entries, mode === "folder");
      const byType = mode === "open" && filter ? all.filter((e) => e.kind === "dir" || matches(e.name, filter!.extensions)) : all;
      const needle = filterInput.value.trim().toLowerCase();
      const entries = needle ? byType.filter((e) => e.name.toLowerCase().includes(needle)) : byType;
      for (const e of entries) {
        const li = el("li", "ov-files-row", { role: "option", "data-name": e.name, "data-kind": e.kind, tabindex: "-1" });
        if (e.hidden) li.dataset.hidden = "";
        li.append(icon(e.kind === "dir" ? "folder" : "file"), el("span", "ov-files-name-text", {}, e.name));
        li.addEventListener("click", () => select(e));
        li.addEventListener("dblclick", () => activate(e));
        list.append(li);
      }
      note.textContent = l.truncated || l.entries.length > FILE_CAP ? S.truncated : entries.length === 0 ? (needle && byType.length > 0 ? S.noMatches : S.emptyFolder) : "";
    }

    function select(e: Entry): void {
      for (const li of list.children) {
        if ((li as HTMLElement).dataset.name === e.name) li.setAttribute("aria-selected", "true");
        else li.removeAttribute("aria-selected");
      }
      if (e.kind === "dir") {
        selected = e.name;
        if (mode === "folder") {
          if (opts.onProjectName) nameInput.placeholder = e.name;
          else nameInput.value = e.name;
        }
      } else if (mode !== "folder") {
        selected = e.name;
        nameInput.value = e.name;
      }
    }

    function activate(e: Entry): void {
      if (e.kind === "dir") void go(joinPath(path, e.name));
      else if (mode === "open") {
        selected = e.name;
        nameInput.value = e.name;
        void choose();
      } else if (mode === "save") {
        nameInput.value = e.name;
      }
    }

    function paintPin(): void {
      const on = pinnedPaths.includes(path);
      pin.setAttribute("aria-pressed", String(on));
      pin.title = on ? S.unpinFolder : S.pinFolder;
      pin.setAttribute("aria-label", pin.title);
    }

    async function setPinned(target: string, on: boolean): Promise<void> {
      try {
        await call("dialog.pin", { path: target, pinned: on });
      } catch (e) {
        setError(errText(e, S.listFailed));
        return;
      }
      pinnedPaths = on ? [...pinnedPaths.filter((x) => x !== target), target] : pinnedPaths.filter((x) => x !== target);
      if (placesData) renderSide({ ...placesData, pinned: pinnedPaths });
      paintPin();
    }

    function renderSide(p: Places): void {
      placesData = p;
      pinnedPaths = p.pinned ?? [];
      side.replaceChildren();
      const norm = (list: (string | { name?: string; path: string })[]): { path: string; name: string }[] =>
        list.map((x) => (typeof x === "string" ? { path: x, name: baseName(x) } : { path: x.path, name: x.name || baseName(x.path) }));
      const groups: [string, { path: string; name: string }[]][] = [
        [S.places, [...norm(p.places ?? []), ...norm(pinnedPaths).filter((x) => !(p.places ?? []).some((d) => (typeof d === "string" ? d : d.path) === x.path))]],
        [S.drives, norm(p.drives ?? [])],
        [S.recents, norm(p.recents ?? [])],
      ];
      for (const [label, items] of groups) {
        if (items.length === 0) continue;
        side.append(el("h3", "ov-files-side-head", {}, label));
        for (const { path: target, name } of items) {
          const b = el("button", "nc-btn", { type: "button", "data-variant": "quiet", "data-path": target }, name);
          b.title = target;
          b.addEventListener("click", () => void go(target));
          if (pinnedPaths.includes(target) && label === S.places) {
            const row = el("div", "ov-files-pinrow");
            const x = el("button", "nc-btn", { type: "button", "data-variant": "quiet", "data-icon": "", "data-size": "sm", title: S.unpinFolder, "aria-label": S.unpinFolder });
            x.append(icon("x"));
            x.addEventListener("click", () => void setPinned(target, false));
            row.append(b, x);
            side.append(row);
          } else side.append(b);
        }
      }
    }

    async function go(target: string): Promise<boolean> {
      setError("");
      try {
        const l = await call<Listing>("dialog.list", { path: target });
        path = l.path;
        pathInput.value = l.path;
        up.disabled = l.parent === null || l.parent === undefined;
        up.dataset.parent = l.parent ?? "";
        selected = "";
        if (opts.onProjectName) nameInput.placeholder = baseName(l.path);
        else if (mode !== "save") nameInput.value = "";
        filterInput.value = "";
        renderList(l);
        paintPin();
        return true;
      } catch (e) {
        setError(errText(e, S.listFailed));
        return false;
      }
    }

    async function commit(target: string): Promise<void> {
      try {
        await call("dialog.commit", { mode, path: target, ...(opts.purpose ? { purpose: opts.purpose } : {}) });
      } catch (e) {
        setError(errText(e, S.listFailed));
        return;
      }
      end(target);
    }

    async function choose(): Promise<void> {
      if (busy || settled) return;
      busy = true;
      try {
        setError("");
        const name = nameInput.value.trim();
        if (mode === "folder" && opts.onProjectName) {
          const target = selected ? joinPath(path, selected) : path;
          opts.onProjectName(name || baseName(target));
          await commit(target);
          return;
        }
        if (mode === "folder") {
          await commit(name === "" ? path : joinPath(path, name));
          return;
        }
        if (name === "") {
          if (selected) await go(joinPath(path, selected));
          return;
        }
        let target = joinPath(path, name);
        if (mode === "open") {
          const st = await call<{ exists: boolean; kind?: string }>("dialog.stat", { path: target }).catch(() => undefined);
          if (st?.exists && st.kind === "dir") {
            await go(target);
            return;
          }
          await commit(target);
          return;
        }
        let st = await call<{ exists: boolean; kind?: string }>("dialog.stat", { path: target }).catch(() => undefined);
        if (st?.exists && st.kind === "dir") {
          await go(target);
          nameInput.value = "";
          return;
        }
        const file = filter && !matches(name, filter.extensions) ? name + dotted(filter.extensions[0]!) : name;
        if (file !== name) {
          target = joinPath(path, file);
          st = await call<{ exists: boolean; kind?: string }>("dialog.stat", { path: target }).catch(() => undefined);
          if (st?.exists && st.kind === "dir") {
            await go(target);
            nameInput.value = "";
            return;
          }
        }
        if (st?.exists) {
          const r = await confirm({ title: S.replaceTitle, message: S.replaceMessage(file), ok: S.replace, danger: true });
          if (!r.ok) return;
        }
        await commit(target);
      } finally {
        busy = false;
      }
    }

    async function makeFolder(): Promise<void> {
      const name = mkInput.value;
      try {
        const r = await call<{ path: string }>("dialog.mkdir", { parent: path, name });
        mkRow.hidden = true;
        mkInput.value = "";
        await go(r.path);
      } catch (e) {
        setError(errText(e, S.listFailed));
      }
    }

    filterSelect.addEventListener("change", () => {
      filter = filters[Number(filterSelect.value)];
      if (mode !== "open" || !listing) return;
      selected = "";
      nameInput.value = "";
      renderList(listing);
    });
    filterInput.addEventListener("input", () => {
      if (listing) renderList(listing);
    });
    filterInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
    });
    pin.addEventListener("click", () => {
      if (path) void setPinned(path, !pinnedPaths.includes(path));
    });
    closeBtn.addEventListener("click", () => end(undefined));
    cancel.addEventListener("click", () => end(undefined));
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      end(undefined);
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) end(undefined);
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void choose();
    });
    up.addEventListener("click", () => {
      if (up.dataset.parent) void go(up.dataset.parent);
    });
    pathInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      void go(pathInput.value.trim());
    });
    mk.addEventListener("click", () => {
      mkRow.hidden = !mkRow.hidden;
      if (!mkRow.hidden) mkInput.focus();
    });
    mkGo.addEventListener("click", () => void makeFolder());
    mkInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      void makeFolder();
    });

    root.append(dlg);
    try {
      dlg.showModal();
    } catch {
      dlg.setAttribute("open", "");
    }

    void (async () => {
      let p: Places;
      try {
        p = await call<Places>("dialog.places", { ...(opts.purpose ? { purpose: opts.purpose } : {}), ...(opts.start ? { start: opts.start } : {}) });
      } catch (e) {
        setError(errText(e, S.listFailed));
        return;
      }
      if (settled) return;
      renderSide(p);
      await go(p.start);
      nameInput.focus();
      if (mode === "save" && nameInput.value) {
        const dot = nameInput.value.lastIndexOf(".");
        nameInput.setSelectionRange(0, dot > 0 ? dot : nameInput.value.length);
      }
    })();
  });
}
