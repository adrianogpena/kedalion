/** The Storage pane: localStorage, sessionStorage and IndexedDB of the page origin. Spec: browser.md L323-324. */
import type { BrowserRoutes } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import { ask } from "../../../../ui/src/core/services";
import { createMenuHost, type MenuEntry } from "../../overlays/menu";
import { storageStrings as S } from "../../strings/devtools-storage";
import type { MountPane } from "../types";
import { copyValue, iconButton, node, paintTable, reportFailure, textButton, watchPage } from "./cookies";
import "../../css/devtools-storage.css";

type Snapshot = BrowserRoutes["storage.list"]["reply"];
type Kind = BrowserRoutes["storage.clear"]["input"]["kind"];
type Editable = BrowserRoutes["storage.set"]["input"]["kind"];

interface Form {
  tab: string;
  kind: Editable;
  /** The edited key; undefined while adding. */
  key: string | undefined;
  root: HTMLElement;
  newKey: HTMLInputElement;
  value: HTMLTextAreaElement;
  title: HTMLElement;
  save: HTMLButtonElement;
  busy: boolean;
}

export const mountStorage: MountPane = (el, dt, visible) => {
  const ctx = dt.browser;
  const menus = createMenuHost();
  let snap: Snapshot | undefined;
  /** The page has no web storage. */
  let unavailable = false;
  let kind: Kind = "local";
  let form: Form | undefined;
  let seq = 0;

  const kindSelect = node(
    "select",
    { class: "nc-input", "aria-label": S.kind, "data-kind": "" },
    node("option", { value: "local" }, S.local),
    node("option", { value: "session" }, S.session),
    node("option", { value: "indexeddb" }, S.indexeddb),
  );
  const filter = node("input", { class: "nc-input", type: "search", placeholder: S.filter, "aria-label": S.filterLabel, spellcheck: "false" });
  const refresh = iconButton("refresh", S.refresh, () => void load());
  const add = textButton(S.add, { "data-a": "add" }, () => openForm(undefined, ""));
  const clear = textButton(S.clear, { "data-a": "clear", title: S.clearHint }, () => void clearKind());
  const cache = node("input", { type: "checkbox", "data-cache": "" });
  const site = textButton(S.clearSite, { "data-a": "site", "data-variant": "danger" }, () => void clearSite());
  const origin = node("div", { class: "br-dt-origin" });
  const list = node("div", { class: "nc-devtools-scroll" });
  el.append(node("div", { class: "nc-devtools-bar" }, refresh, kindSelect, filter, add, clear, node("label", { class: "nc-check" }, cache, S.includeCache), site), origin, list);

  kindSelect.addEventListener("change", () => {
    kind = kindSelect.value as Kind;
    closeForm();
    render();
  });
  filter.addEventListener("input", () => render());

  function items(): { key: string; value: string }[] {
    if (!snap) return [];
    return kind === "indexeddb" ? snap.indexedDb.map((key) => ({ key, value: "" })) : snap[kind];
  }

  function render(): void {
    const all = items();
    const edit = kind !== "indexeddb";
    refresh.disabled = ctx.store.activeId.get() === undefined;
    add.disabled = !snap || !edit;
    clear.disabled = all.length === 0;
    site.disabled = !snap;
    origin.hidden = !snap;
    origin.textContent = origin.title = snap?.origin ?? "";
    if (unavailable) {
      list.replaceChildren(node("div", { class: "nc-devtools-msg" }, S.noWebStorage));
      return;
    }
    if (!snap) {
      list.replaceChildren();
      return;
    }
    const needle = filter.value.trim().toLowerCase();
    paintTable(
      list,
      edit ? [S.key, S.value, S.actions] : [S.database, S.actions],
      all
        .filter((i) => !needle || i.key.toLowerCase().includes(needle))
        .map((i) => ({
          key: i.key,
          cells: edit ? [i.key, i.value] : [i.key],
          current: edit && form?.key === i.key,
          actions: [iconButton("trash", S.delete, () => void remove(i.key))],
          ...(edit ? { select: () => openForm(i.key, i.value) } : {}),
          menu: (at, tr) => {
            const entries: MenuEntry[] = [
              ...(edit ? [{ label: S.select, run: () => openForm(i.key, i.value) }] : []),
              { label: S.copyKey, run: () => copy(i.key) },
              ...(edit ? [{ label: S.copyValue, run: () => copy(i.value) }] : []),
              { label: "", sep: true },
              { label: S.delete, run: () => void remove(i.key) },
            ];
            menus.open(entries, at, tr);
          },
        })),
      S.empty,
    );
  }

  async function load(): Promise<void> {
    const n = ++seq;
    const tab = ctx.store.activeId.get();
    let next: Snapshot | undefined;
    let none = false;
    if (tab !== undefined) {
      try {
        next = await ctx.call("storage.list", { tab });
      } catch (e) {
        if (n !== seq || tab !== ctx.store.activeId.get()) return;
        if (e instanceof RpcError && e.code === "noWebStorage") none = true;
        else reportFailure(ctx, e, S.failed);
      }
      if (n !== seq || tab !== ctx.store.activeId.get()) return;
    }
    snap = next;
    unavailable = none;
    render();
  }

  function copy(text: string): void {
    copyValue(ctx, text, S.copied, S.copyFailed);
  }

  function closeForm(): void {
    form?.root.remove();
    form = undefined;
  }

  function openForm(key: string | undefined, current: string): void {
    const tab = ctx.store.activeId.get();
    if (tab === undefined || kind === "indexeddb") return;
    closeForm();
    const value = node("textarea", { class: "nc-input", rows: "5", spellcheck: "false", "aria-label": S.value, "data-f": "value" });
    value.value = current;
    const newKey = node("input", { class: "nc-input", type: "text", spellcheck: "false", placeholder: S.key, "aria-label": S.key, "data-f": "key" });
    const f: Form = {
      tab,
      kind,
      key,
      root: node("div", { class: "nc-devtools-detail", role: "group", "aria-label": S.formLabel }),
      newKey,
      value,
      title: node("strong", { class: "br-dt-title" }, key ?? S.newItem),
      save: textButton(S.save, { "data-a": "save", "data-variant": "primary" }, () => void save()),
      busy: false,
    };
    f.save.disabled = key === undefined;
    newKey.addEventListener("input", () => (f.save.disabled = f.busy || !newKey.value.trim()));
    const close = iconButton("x", S.close, () => {
      closeForm();
      render();
    });
    const body = node("div", { class: "br-dt-form" }, ...(key === undefined ? [newKey] : []), value, f.save);
    f.root.append(node("div", { class: "nc-devtools-sub" }, f.title, iconButton("copy", S.copyValue, () => copy(value.value)), close), body);
    form = f;
    el.append(f.root);
    render();
  }

  async function save(): Promise<void> {
    const f = form;
    if (!f || f.busy) return;
    const key = f.key ?? f.newKey.value.trim();
    if (f.key === undefined && !key) return;
    f.busy = true;
    f.save.disabled = true;
    try {
      await ctx.call("storage.set", { tab: f.tab, kind: f.kind, key, value: f.value.value });
      f.key = key;
      f.title.textContent = key;
      f.newKey.remove();
      ctx.error(undefined);
      ctx.notice(S.saved);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
    f.busy = false;
    f.save.disabled = f.key === undefined && !f.newKey.value.trim();
  }

  async function change(fn: (tab: string) => Promise<unknown>, after: () => void): Promise<void> {
    const tab = ctx.store.activeId.get();
    if (tab === undefined) return;
    try {
      await fn(tab);
      after();
      ctx.error(undefined);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
  }

  function remove(key: string): Promise<void> {
    const from = kind;
    return change(
      (tab) => ctx.call("storage.remove", { tab, kind: from, key }),
      () => {
        if (form?.kind === from && form.key === key) closeForm();
      },
    );
  }

  function clearKind(): Promise<void> {
    const from = kind;
    return change((tab) => ctx.call("storage.clear", { tab, kind: from }), closeForm);
  }

  async function clearSite(): Promise<void> {
    const tab = ctx.store.activeId.get();
    if (tab === undefined || !snap) return;
    const includeCache = cache.checked;
    const answer = await ask.confirm({ title: S.clearSiteTitle, message: S.clearSiteMessage(snap.origin, includeCache), ok: S.clearSite, danger: true });
    if (!answer.ok) return;
    try {
      await ctx.call("storage.clearOrigin", { tab, includeCache });
      closeForm();
      ctx.error(undefined);
      ctx.notice(S.cleared);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
  }

  const stop = watchPage(ctx, visible, {
    reset() {
      menus.closeAll();
      closeForm();
      snap = undefined;
      unavailable = false;
      render();
    },
    load: () => void load(),
  });
  render();

  return () => {
    seq++;
    stop();
    menus.closeAll();
    el.replaceChildren();
  };
};
