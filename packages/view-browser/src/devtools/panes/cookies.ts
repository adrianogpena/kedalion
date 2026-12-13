/** The Cookies pane, plus the DOM and loading helpers it shares with the Storage pane. Spec: browser.md L323-324. */
import type { BrowserCookie } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import { ask } from "../../../../ui/src/core/services";
import { effect, type Signal } from "../../../../ui/src/core/signal";
import type { BrowserCtx } from "../../ctx";
import { createMenuHost } from "../../overlays/menu";
import { cookiesStrings as S } from "../../strings/devtools-cookies";
import { copyText } from "../../toolbar/menu";
import type { MountPane } from "../types";
import "../../css/devtools-cookies.css";

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) e.setAttribute(name, value);
  e.append(...children);
  return e;
}

export function textButton(label: string, attrs: Record<string, string>, run: () => void): HTMLButtonElement {
  const b = node("button", { class: "nc-btn", "data-size": "sm", type: "button", ...attrs }, label);
  b.addEventListener("click", run);
  return b;
}

export function iconButton(icon: string, label: string, run: () => void): HTMLButtonElement {
  const b = node("button", { class: "nc-btn", "data-variant": "quiet", "data-size": "sm", "data-icon": "", type: "button", "aria-label": label, title: label, "data-act": icon });
  b.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    run();
  });
  return b;
}

export interface RowSpec {
  key: string;
  cells: string[];
  actions: HTMLButtonElement[];
  current?: boolean;
  select?(): void;
  menu(at: { x: number; y: number }, tr: HTMLElement): void;
}

function row(spec: RowSpec): HTMLTableRowElement {
  const tr = node("tr", { tabindex: "0", "data-key": spec.key });
  if (spec.current) tr.setAttribute("aria-current", "true");
  for (const text of spec.cells) tr.append(node("td", { title: text }, text));
  tr.append(node("td", {}, node("span", { class: "br-dt-rowact" }, ...spec.actions)));
  tr.addEventListener("click", () => spec.select?.());
  tr.addEventListener("keydown", (ev) => {
    if (ev.target !== tr || !spec.select || (ev.key !== "Enter" && ev.key !== " ")) return;
    ev.preventDefault();
    spec.select();
  });
  tr.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    let at = { x: ev.clientX, y: ev.clientY };
    if (!at.x && !at.y) {
      const r = tr.getBoundingClientRect();
      at = { x: r.left, y: r.bottom };
    }
    spec.menu(at, tr);
  });
  return tr;
}

/** Replaces the list with a table, or with `empty` when there is no row. The focused row or row button stays focused. */
export function paintTable(list: HTMLElement, head: string[], rows: RowSpec[], empty: string): void {
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && list.contains(active);
  const key = inside ? active.closest("tr")?.dataset.key : undefined;
  const act = inside ? active.dataset.act : undefined;
  if (!rows.length) {
    list.replaceChildren(node("div", { class: "nc-devtools-msg" }, empty));
    return;
  }
  list.replaceChildren(
    node("table", { class: "nc-devtools-table br-dt-table" }, node("thead", {}, node("tr", {}, ...head.map((h) => node("th", {}, h)))), node("tbody", {}, ...rows.map(row))),
  );
  if (key === undefined) return;
  const tr = [...list.querySelectorAll<HTMLTableRowElement>("tbody tr")].find((r) => r.dataset.key === key);
  (act ? tr?.querySelector<HTMLElement>(`[data-act="${act}"]`) : tr)?.focus();
}

/**
 * Calls `load` when the pane turns visible, the tab changes, or the page loads again (new url, or `loading` ends).
 * `reset` runs first when the tab is not the one shown before.
 */
export function watchPage(browser: BrowserCtx, visible: Signal<boolean>, on: { reset(): void; load(): void }): () => void {
  let tab: string | undefined;
  let url: string | undefined;
  let loading = false;
  let was = false;
  return effect(() => {
    const shown = visible.get();
    const t = browser.store.activeTab.get();
    if (!shown) {
      was = false;
      return;
    }
    const changed = t?.id !== tab;
    const again = !was || changed || t?.url !== url || (loading && t?.loading === false);
    was = true;
    tab = t?.id;
    url = t?.url;
    loading = t?.loading ?? false;
    if (changed) on.reset();
    if (again) on.load();
  });
}

export function reportFailure(browser: BrowserCtx, e: unknown, fallback: string): void {
  const text = e instanceof Error && e.message ? e.message : fallback;
  if (e instanceof RpcError && (e.kind === "invalid" || e.kind === "forbidden" || e.kind === "notfound")) browser.notice(text);
  else browser.error(text);
}

export function copyValue(browser: BrowserCtx, text: string, copied: string, failed: string): void {
  copyText(text).then(
    () => browser.notice(copied),
    () => browser.error(failed),
  );
}

export function formatExpires(expires: number | undefined): string {
  return expires === undefined ? S.session : new Date(expires * 1000).toISOString().replace("T", " ").slice(0, 19);
}

/** Unix seconds of a UTC date text ("2030-01-31 12:00:00" or ISO); undefined for empty (session), null when invalid. */
export function parseExpires(text: string): number | undefined | null {
  const s = text.trim();
  if (!s || s.toLowerCase() === "session") return undefined;
  const ms = Date.parse(/z$|[+-]\d\d:?\d\d$/i.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

type Identity = Pick<BrowserCookie, "name" | "domain" | "path">;
type SameSite = "Strict" | "Lax" | "None";

interface Form {
  tab: string;
  /** The stored cookie this form edits; undefined for a new one. */
  original: Identity | undefined;
  root: HTMLElement;
  title: HTMLElement;
  name: HTMLInputElement;
  value: HTMLTextAreaElement;
  domain: HTMLInputElement;
  path: HTMLInputElement;
  expires: HTMLInputElement;
  sameSite: HTMLSelectElement;
  httpOnly: HTMLInputElement;
  secure: HTMLInputElement;
  save: HTMLButtonElement;
  busy: boolean;
}

const keyOf = (c: Identity): string => `${c.domain}\t${c.path}\t${c.name}`;
const bare = (domain: string): string => domain.replace(/^\./, "");
const isSameSite = (v: string | undefined): v is SameSite => v === "Strict" || v === "Lax" || v === "None";

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}

export const mountCookies: MountPane = (el, dt, visible) => {
  const ctx = dt.browser;
  const menus = createMenuHost();
  let cookies: BrowserCookie[] = [];
  let loaded = false;
  let scope: "page" | "all" = "page";
  let form: Form | undefined;
  let seq = 0;

  const scopeSelect = node(
    "select",
    { class: "nc-input", "aria-label": S.scope, "data-scope": "" },
    node("option", { value: "page" }, S.scopePage),
    node("option", { value: "all" }, S.scopeAll),
  );
  const filter = node("input", { class: "nc-input", type: "search", placeholder: S.filter, "aria-label": S.filterLabel, spellcheck: "false" });
  const add = textButton(S.add, { "data-a": "add" }, () => openForm(undefined));
  const clearPage = textButton(S.clearPage, { "data-a": "clearpage", title: S.clearPageHint }, () => void clear("page"));
  const clearAll = textButton(S.clearAll, { "data-a": "clearall", "data-variant": "danger", title: S.clearAllHint }, () => void clear("all"));
  const refresh = iconButton("refresh", S.refresh, () => void load());
  const list = node("div", { class: "nc-devtools-scroll" });
  el.append(node("div", { class: "nc-devtools-bar" }, refresh, scopeSelect, filter, add, clearPage, clearAll), list);

  scopeSelect.addEventListener("change", () => {
    scope = scopeSelect.value === "all" ? "all" : "page";
    void load();
  });
  filter.addEventListener("input", () => render());

  function render(): void {
    const none = ctx.store.activeId.get() === undefined;
    for (const b of [add, clearPage, clearAll, refresh]) b.disabled = none;
    if (!loaded) {
      list.replaceChildren();
      return;
    }
    const needle = filter.value.trim().toLowerCase();
    const selected = form?.original ? keyOf(form.original) : undefined;
    paintTable(
      list,
      [S.name, S.value, S.domain, S.path, S.expires, S.flags, S.actions],
      cookies
        .filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.domain.toLowerCase().includes(needle))
        .map((c) => ({
          key: keyOf(c),
          cells: [c.name, c.value, c.domain, c.path, formatExpires(c.expires), [c.httpOnly && "HttpOnly", c.secure && "Secure", c.sameSite && `SameSite=${c.sameSite}`].filter(Boolean).join(" ")],
          current: keyOf(c) === selected,
          actions: [iconButton("copy", S.copyValue, () => copy(c.value)), iconButton("pencil", S.edit, () => openForm(c)), iconButton("trash", S.delete, () => void remove(c))],
          select: () => openForm(c),
          menu: (at, tr) =>
            void menus.open(
              [
                { label: S.select, run: () => openForm(c) },
                { label: S.copyName, run: () => copy(c.name) },
                { label: S.copyValue, run: () => copy(c.value) },
                { label: "", sep: true },
                { label: S.delete, run: () => void remove(c) },
              ],
              at,
              tr,
            ),
        })),
      S.empty,
    );
  }

  async function load(): Promise<void> {
    const n = ++seq;
    const tab = ctx.store.activeId.get();
    if (tab === undefined) {
      cookies = [];
      loaded = false;
      render();
      return;
    }
    let next: BrowserCookie[] = [];
    try {
      next = (await ctx.call("cookies.list", { tab, scope })).cookies;
    } catch (e) {
      if (n !== seq || tab !== ctx.store.activeId.get()) return;
      reportFailure(ctx, e, S.failed);
    }
    if (n !== seq || tab !== ctx.store.activeId.get()) return;
    cookies = next;
    loaded = true;
    render();
  }

  function copy(text: string): void {
    copyValue(ctx, text, S.copied, S.copyFailed);
  }

  function closeForm(): void {
    form?.root.remove();
    form = undefined;
  }

  function openForm(c: BrowserCookie | undefined): void {
    const tab = ctx.store.activeId.get();
    if (tab === undefined) return;
    closeForm();
    const input = (field: string, value: string, attrs: Record<string, string> = {}): HTMLInputElement => {
      const i = node("input", { class: "nc-input", type: "text", spellcheck: "false", "data-f": field, ...attrs });
      i.value = value;
      return i;
    };
    const check = (field: string, on: boolean): HTMLInputElement => {
      const i = node("input", { type: "checkbox", "data-f": field });
      i.checked = on;
      return i;
    };
    const value = node("textarea", { class: "nc-input", rows: "3", spellcheck: "false", "data-f": "value" });
    value.value = c?.value ?? "";
    const sameSite = node(
      "select",
      { class: "nc-input", "data-f": "samesite" },
      node("option", { value: "" }, S.sameSiteNone),
      ...["Strict", "Lax", "None"].map((v) => node("option", { value: v }, v)),
    );
    sameSite.value = isSameSite(c?.sameSite) ? c.sameSite : "";
    const f: Form = {
      tab,
      original: c && { name: c.name, domain: c.domain, path: c.path },
      root: node("div", { class: "nc-devtools-detail", role: "group", "aria-label": S.formLabel }),
      title: node("strong", { class: "br-dt-title" }, c ? c.name : S.newCookie),
      name: input("name", c?.name ?? ""),
      value,
      domain: input("domain", c ? c.domain : hostOf(ctx.store.activeTab.get()?.url)),
      path: input("path", c?.path ?? "/"),
      expires: input("expires", c?.expires === undefined ? "" : formatExpires(c.expires), { placeholder: S.expiresHint }),
      sameSite,
      httpOnly: check("httponly", c?.httpOnly ?? false),
      secure: check("secure", c?.secure ?? false),
      save: textButton(S.save, { "data-a": "save", "data-variant": "primary" }, () => void save()),
      busy: false,
    };
    f.save.disabled = !f.name.value.trim();
    f.name.addEventListener("input", () => (f.save.disabled = f.busy || !f.name.value.trim()));
    f.expires.addEventListener("input", () => f.expires.removeAttribute("aria-invalid"));
    f.root.append(
      node("div", { class: "nc-devtools-sub" }, f.title, iconButton("copy", S.copyValue, () => copy(f.value.value)), iconButton("x", S.close, () => {
        closeForm();
        render();
      })),
      node(
        "div",
        { class: "br-dt-form" },
        node("label", {}, S.name, f.name),
        node("label", {}, S.value, f.value),
        node("label", {}, S.domain, f.domain),
        node("label", {}, S.path, f.path),
        node("label", {}, S.expires, f.expires),
        node("label", {}, S.sameSite, f.sameSite),
        node("label", { class: "nc-check" }, f.httpOnly, "HttpOnly"),
        node("label", { class: "nc-check" }, f.secure, "Secure"),
        f.save,
      ),
    );
    form = f;
    el.append(f.root);
    render();
  }

  async function save(): Promise<void> {
    const f = form;
    if (!f || f.busy) return;
    const name = f.name.value.trim();
    if (!name) return;
    const expires = parseExpires(f.expires.value);
    if (expires === null) {
      f.expires.setAttribute("aria-invalid", "true");
      f.expires.focus();
      return;
    }
    const domain = f.domain.value.trim();
    const path = f.path.value.trim() || "/";
    const sameSite = f.sameSite.value;
    const isNew = !f.original;
    const old = f.original;
    f.busy = true;
    f.save.disabled = true;
    let ok = false;
    try {
      if (old && (old.name !== name || old.domain !== domain || old.path !== path)) {
        await ctx.call("cookies.delete", { tab: f.tab, ...old });
        f.original = undefined;
      }
      await ctx.call("cookies.set", {
        tab: f.tab,
        cookie: {
          name,
          value: f.value.value,
          ...(domain ? { domain } : {}),
          path,
          ...(expires !== undefined && expires > 0 ? { expires } : {}),
          httpOnly: f.httpOnly.checked,
          secure: f.secure.checked,
          ...(isSameSite(sameSite) ? { sameSite } : {}),
        },
      });
      ok = true;
      f.original = { name, domain: domain || hostOf(ctx.store.activeTab.get()?.url), path };
      f.title.textContent = name;
      ctx.error(undefined);
      ctx.notice(isNew ? S.added : S.saved);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
    f.busy = false;
    f.save.disabled = !f.name.value.trim();
    if (!ok || form !== f || !f.original) return;
    // The browser may store the domain with a leading dot.
    const wanted = f.original;
    const same = (c: BrowserCookie) => c.name === wanted.name && c.path === wanted.path;
    const stored = cookies.find((c) => same(c) && c.domain === wanted.domain) ?? cookies.find((c) => same(c) && bare(c.domain) === bare(wanted.domain));
    if (stored) {
      f.original = { name: stored.name, domain: stored.domain, path: stored.path };
      f.domain.value = stored.domain;
      render();
    }
  }

  async function remove(c: BrowserCookie): Promise<void> {
    const tab = ctx.store.activeId.get();
    if (tab === undefined) return;
    try {
      await ctx.call("cookies.delete", { tab, name: c.name, domain: c.domain, path: c.path });
      if (form?.original && keyOf(form.original) === keyOf(c)) closeForm();
      ctx.error(undefined);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
  }

  async function clear(what: "page" | "all"): Promise<void> {
    const tab = ctx.store.activeId.get();
    if (tab === undefined) return;
    if (what === "all") {
      const answer = await ask.confirm({ title: S.clearAllTitle, message: S.clearAllMessage, ok: S.clearAll, danger: true });
      if (!answer.ok) return;
    }
    try {
      await ctx.call("cookies.clear", { tab, scope: what });
      closeForm();
      ctx.error(undefined);
    } catch (e) {
      reportFailure(ctx, e, S.failed);
    }
    await load();
  }

  const stop = watchPage(ctx, visible, {
    reset() {
      menus.closeAll();
      closeForm();
      cookies = [];
      loaded = false;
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
