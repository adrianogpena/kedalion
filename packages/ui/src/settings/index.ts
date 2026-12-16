import { html, raw } from "@kedalion/nocturne/escaping.js";
import { config, configError, patchFor, reloadConfig, saveSetting, schema, setting } from "../core/config";
import { go, route } from "../core/router";
import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { draftGuards, settingsPages, views, type SettingsPageDef } from "../core/registry";
import { ask, notify } from "../core/services";
import { onTopic, popout } from "../core/socket";
import { uiSettingsStrings as S } from "@kedalion/strings";
import {
  buildRows,
  coerce,
  draftOf,
  emptyDraftItem,
  isModified,
  isVisible,
  parseQuery,
  searchRows,
  type Rec,
  type Row,
} from "./model";
import { icon, rowHtml, type RenderState } from "./render";
import type { ApprovalItem } from "./row-extras";

const BANNER_MS = 5000;

export { registerRowExtras, rowExtras, approvalHook, approvalPrefix } from "./row-extras";
export type { RowExtra, RowKind, CustomContext } from "./row-extras";
export { parseQuery, searchRows } from "./model";

type ApprovalsDef = RouteShape & {
  id: "config.approvals.get";
  input: { _zod: { input: Rec } };
  output: { _zod: { output: { unapproved: ApprovalItem[] } } };
};

const ERR_CONFIG = "settings.config";
const running = new Map<string, unknown>();
let lastPage: string | undefined;
let lastView = route.get().view !== "settings" ? route.get().view : "";
route.subscribe((r) => {
  if (r.view !== "settings") lastView = r.view;
});

/** Remembers the values the server started with, so "Restart to apply" can compare. Called on open; call earlier to be exact. */
export function captureRunning(): void {
  for (const r of buildRows(schema.get())) {
    if (r.field.needsRestart && !running.has(r.id)) running.set(r.id, setting(r.id));
  }
}

type El = HTMLElement;

export function mountSettings(root: HTMLElement, opts: { onlyView?: boolean } = {}): () => void {
  const onlyView = opts.onlyView ?? popout === "settings";
  const drafts = new Map<string, unknown[]>();
  const problems = new Map<string, string>();
  const errorKeys = new Set<string>();
  let approvals: ApprovalItem[] = [];
  let query = "";
  let page = "";
  let inflight = 0;
  let banner = false;
  let bannerTimer: ReturnType<typeof setTimeout> | undefined;
  let hostCleanup: (() => void) | undefined;
  let customCleanups: (() => void)[] = [];
  let dead = false;

  const rows = (): Row[] => buildRows(schema.get()).filter((r) => !onlyView || pageDefs().some((d) => d.id === r.page));
  const rowById = (id: string | undefined): Row | undefined => rows().find((r) => r.id === id);
  const state = (): RenderState => ({
    get: (k) => setting(k),
    value: (r) => setting(r.id),
    drafts,
    problems,
    approvals,
    running,
  });
  const ownPage = (d: SettingsPageDef): boolean => {
    if (!onlyView || popout === undefined) return true;
    const top = d.parent ?? d.id;
    return (top === "terminal" ? "explorer" : top) === popout;
  };
  const pageDefs = (): SettingsPageDef[] => settingsPages.get().filter(ownPage);
  const known = (id: string | null | undefined): id is string => !!id && pageDefs().some((p) => p.id === id);
  const titleOf = (id: string): string => pageDefs().find((p) => p.id === id)?.title ?? id;
  const topPages = (): SettingsPageDef[] => {
    const rank = (p: SettingsPageDef): number => (p.id === "general" ? 0 : 1);
    return pageDefs()
      .filter((p) => !p.parent)
      .sort((a, b) => rank(a) - rank(b));
  };

  root.innerHTML = String(html`<div class="st-page" role="region" aria-label="${S.title}">
    <header class="st-head"><h1>${S.title}</h1>
      <input class="nc-input st-q" id="st-q" type="search" autocomplete="off" spellcheck="false" placeholder="${S.searchPlaceholder}" aria-label="${S.searchLabel}">
      <button class="nc-btn" data-size="sm" type="button" data-act="toggle-modified" aria-pressed="false">@modified</button>
      <output class="st-count" id="st-count"></output>
      <button class="nc-btn nc-push" data-icon data-variant="quiet" type="button" data-act="close" aria-label="${S.close}">${icon("x")}</button>
    </header>
    <nav class="st-nav" aria-label="${S.navLabel}"><ul id="st-nav"></ul></nav>
    <div class="st-body" id="st-body"><div id="st-banners"></div><div id="st-rows"></div><div id="st-host"></div></div>
  </div>`);

  const q = <T extends El = El>(sel: string): T => root.querySelector(sel) as T;
  const qInput = q<HTMLInputElement>("#st-q");
  const navEl = q("#st-nav");
  const bodyEl = q("#st-body");
  const rowsEl = q("#st-rows");
  const hostEl = q("#st-host");
  const bannersEl = q("#st-banners");
  const countEl = q("#st-count");
  const modBtn = q('[data-act="toggle-modified"]');

  function setError(key: string, text: string | undefined, action?: { label: string; run: () => void }): void {
    if (text === undefined) errorKeys.delete(key);
    else errorKeys.add(key);
    notify.errorBar(key, text, action);
  }

  function fail(row: Row, message: string): void {
    problems.set(row.id, message);
    setError(`settings.${row.id}`, `${row.id}: ${message}`);
    render();
  }

  function clearProblem(id: string): void {
    problems.delete(id);
    setError(`settings.${id}`, undefined);
  }

  async function write(row: Row, value: unknown): Promise<boolean> {
    inflight++;
    try {
      await saveSetting(patchFor(row.id, value));
      clearProblem(row.id);
      void loadApprovals();
      return true;
    } catch (e) {
      fail(row, e instanceof RpcError ? e.message : S.saveFailed);
      return false;
    } finally {
      inflight--;
      render();
    }
  }

  async function commit(row: Row, raw: unknown): Promise<boolean> {
    clearProblem(row.id);
    const c = coerce(row, raw, setting(row.id));
    if (!c.ok) {
      fail(row, c.error);
      return false;
    }
    return write(row, c.value);
  }

  async function loadApprovals(): Promise<void> {
    try {
      approvals = (await rpc<ApprovalsDef>("config.approvals.get", {})).unapproved;
    } catch {
      return;
    }
    if (!dead) render();
  }

  const isDirty = (id: string): boolean => {
    const row = rowById(id);
    const d = drafts.get(id);
    return !!row && !!d && JSON.stringify(d) !== JSON.stringify(draftOf(row, setting(id)));
  };
  const anyDirty = (): boolean => [...drafts.keys()].some(isDirty);

  async function confirmLeave(): Promise<boolean> {
    const forms = draftGuards().filter((g) => g.dirty());
    if (!anyDirty() && forms.length === 0) return true;
    const r = await ask.confirm({ title: S.discardTitle, message: S.discardMessage, ok: S.discard, danger: true });
    if (r.ok) for (const g of forms) g.discard();
    return r.ok;
  }

  /* ---------- page ---------- */
  function showPage(id: string): void {
    page = id;
    lastPage = id;
    query = "";
    qInput.value = "";
    drafts.clear();
    hostCleanup?.();
    hostCleanup = undefined;
    hostEl.innerHTML = "";
    const def = pageDefs().find((p) => p.id === id);
    if (def?.mount) hostCleanup = def.mount(hostEl) ?? undefined;
    render();
    bodyEl.scrollTop = 0;
  }

  async function gotoPage(id: string): Promise<void> {
    if (!known(id) || (id === page && !query)) return;
    if (!(await confirmLeave())) return;
    showPage(id);
    go("settings", { page: id });
  }

  async function closeSettings(): Promise<void> {
    if (!(await confirmLeave())) return;
    if (onlyView && popout !== undefined) {
      go(popout);
      return;
    }
    go(lastView || views.get()[0]?.id || "");
  }

  /* ---------- render ---------- */
  function pageHasMod(id: string): boolean {
    return rows().some((r) => r.page === id && isModified(r, setting(r.id)));
  }

  function navItem(p: SettingsPageDef): ReturnType<typeof html> {
    const kids = pageDefs().filter((c) => c.parent === p.id);
    const link = (d: SettingsPageDef, mod: boolean) =>
      html`<a href="#/settings/${d.id}" data-page="${d.id}" aria-current="${String(!query.trim() && d.id === page)}">${d.title}${mod ? html`<small aria-hidden="true">·</small><span class="nc-sr">${S.hasChanges}</span>` : ""}</a>`;
    return html`<li>${link(p, pageHasMod(p.id) || kids.some((k) => pageHasMod(k.id)))}${kids.length > 0 ? html`<ul>${kids.map((k) => html`<li>${link(k, pageHasMod(k.id))}</li>`)}</ul>` : ""}</li>`;
  }

  function sections(list: Row[], st: RenderState): ReturnType<typeof html> {
    const out: ReturnType<typeof html>[] = [];
    let last: string | undefined;
    let buf: ReturnType<typeof html>[] = [];
    const flush = () => {
      if (last !== undefined) out.push(html`<section class="nc-setrows nc-cq" data-resettable aria-label="${last}"><h3 class="nc-label">${last}</h3>${buf}</section>`);
      buf = [];
    };
    for (const r of list) {
      if (r.group !== last) {
        flush();
        last = r.group;
      }
      buf.push(rowHtml(r, st));
    }
    flush();
    return html`${out}`;
  }

  function bodyHtml(st: RenderState): ReturnType<typeof html> {
    if (query.trim()) {
      const p = parseQuery(query);
      const hits = searchRows(rows(), query, { get: st.get, value: st.value });
      const pages =
        !p.modified && !p.id && p.text
          ? pageDefs().filter((d) => d.mount && d.title.toLowerCase().includes(p.text))
          : [];
      const n = hits.length + pages.length;
      countEl.textContent = n === 1 ? S.countOne : S.countMany(n);
      if (n === 0) return html`<p class="st-intro" id="st-nohit">${S.noResults}</p>`;
      return html`${pages.map((d) => html`<div class="st-hit nc-setrows nc-cq" data-resettable><span class="st-path">${d.parent ? `${titleOf(d.parent)} › ${d.title}` : d.title}</span><div class="nc-setrow"><span class="nc-setrow-name">${d.title}</span><small class="nc-setrow-note">${S.pageHit}</small><button class="nc-btn nc-setrow-ctl" data-size="sm" type="button" data-act="goto" data-arg="${d.id}">${S.open}</button></div></div>`)}${hits.map((r) => html`<div class="st-hit nc-setrows nc-cq" data-resettable><span class="st-path">${titleOf(r.page)} › ${r.group}</span>${rowHtml(r, st)}</div>`)}`;
    }
    countEl.textContent = "";
    const list = rows().filter((r) => r.page === page && isVisible(r, st.get));
    return html`<h2>${titleOf(page)}</h2>${sections(list, st)}`;
  }

  function focusKey(el: Element | null): string | undefined {
    if (!el || !rowsEl.contains(el)) return undefined;
    const d = (el as El).dataset;
    if (d.k) return `k:${d.k}:${d.v ?? ""}`;
    if (d.dr) return `d:${d.dr}:${d.i ?? ""}:${d.c ?? ""}`;
    return undefined;
  }

  function render(): void {
    if (dead) return;
    const top = bodyEl.scrollTop;
    const active = root.ownerDocument.activeElement;
    const fk = focusKey(active);
    const keep =
      active && (active as El).dataset?.text !== undefined && (active as HTMLInputElement).value !== (active as El).dataset.orig
        ? { key: fk, value: (active as HTMLInputElement).value }
        : undefined;
    for (const c of customCleanups) c();
    customCleanups = [];
    const st = state();
    const unreadable = configError.get();
    rowsEl.innerHTML = String(html`<fieldset class="st-fs" ${unreadable !== undefined ? raw("disabled") : ""}>${bodyHtml(st)}</fieldset>`);
    hostEl.hidden = !!query.trim();
    for (const host of rowsEl.querySelectorAll<El>("[data-custom]")) {
      const row = rowById(host.dataset.custom);
      const fn = row?.extra.custom;
      if (!row || !fn) continue;
      const done = fn(host, {
        key: row.id,
        value: setting(row.id),
        get: (k) => setting(k),
        save: async (v) => {
          await write(row, v);
        },
      });
      if (done) customCleanups.push(done);
    }
    navEl.innerHTML = String(html`${topPages().map(navItem)}`);
    modBtn.setAttribute("aria-pressed", String(/@modified/.test(query)));
    bodyEl.scrollTop = top;
    if (fk) {
      for (const el of rowsEl.querySelectorAll<El>("[data-k],[data-dr]")) {
        if (focusKey(el) !== fk) continue;
        if (keep && keep.key === fk) (el as HTMLInputElement).value = keep.value;
        el.focus?.();
        break;
      }
    }
  }

  function renderBanner(): void {
    bannersEl.innerHTML = banner ? String(html`<div class="nc-banner">${icon("info")}<div class="nc-banner-text">${S.configChangedBanner}</div></div>`) : "";
    clearTimeout(bannerTimer);
    if (banner) {
      bannerTimer = setTimeout(() => {
        banner = false;
        renderBanner();
      }, BANNER_MS);
    }
  }

  function syncConfigError(): void {
    const err = configError.get();
    setError(ERR_CONFIG, err === undefined ? undefined : S.configUnreadable(err), err === undefined ? undefined : { label: S.reload, run: () => void reloadConfig().catch(() => {}) });
    render();
  }

  /* ---------- events ---------- */
  function setDraft(t: HTMLInputElement | HTMLSelectElement): void {
    const id = t.dataset.dr as string;
    const row = rowById(id);
    if (!row) return;
    const d = drafts.get(id) ?? draftOf(row, setting(id));
    drafts.set(id, d);
    const i = Number(t.dataset.i);
    if (row.kind === "list") d[i] = t.value;
    else if (row.kind === "map") (d[i] as string[])[Number(t.dataset.c)] = t.value;
    else (d[i] as Rec)[t.dataset.c as string] = t.value;
    const dirty = isDirty(id);
    for (const box of rowsEl.querySelectorAll<El>("[data-draft]")) {
      if (box.dataset.draft !== id) continue;
      for (const b of box.querySelectorAll<HTMLButtonElement>('[data-act="dr-save"],[data-act="dr-cancel"]')) b.disabled = !dirty;
    }
  }

  function commitText(t: HTMLInputElement): void {
    const row = rowById(t.dataset.k);
    if (!row || t.value === t.dataset.orig) return;
    t.dataset.orig = t.value;
    void commit(row, t.value);
  }

  const onClick = (e: Event): void => {
    const target = e.target as El;
    const nav = target.closest<El>("[data-page]");
    if (nav) {
      e.preventDefault();
      void gotoPage(nav.dataset.page as string);
      return;
    }
    const a = target.closest<HTMLButtonElement>("[data-act]");
    if (!a || a.disabled) return;
    const id = a.dataset.arg ?? "";
    const row = rowById(id);
    switch (a.dataset.act) {
      case "close":
        void closeSettings();
        break;
      case "toggle-modified":
        qInput.value = /@modified/.test(qInput.value) ? qInput.value.replace("@modified", "").trim() : `@modified ${qInput.value}`.trim();
        query = qInput.value;
        render();
        break;
      case "goto":
        void gotoPage(id);
        break;
      case "reset":
        if (row) {
          drafts.delete(id);
          clearProblem(id);
          void write(row, structuredClone(row.field.default));
        }
        break;
      case "allow":
        if (row) void write(row, setting(id));
        break;
      case "dr-add":
        if (row) {
          const d = drafts.get(id) ?? draftOf(row, setting(id));
          d.push(emptyDraftItem(row));
          drafts.set(id, d);
          render();
        }
        break;
      case "dr-rm":
        if (row) {
          const d = drafts.get(id) ?? draftOf(row, setting(id));
          d.splice(Number(a.dataset.i), 1);
          drafts.set(id, d);
          render();
        }
        break;
      case "dr-cancel":
        drafts.delete(id);
        problems.delete(id);
        render();
        break;
      case "dr-save":
        if (row) {
          const d = drafts.get(id);
          if (d) {
            void commit(row, d).then((ok) => {
              if (ok) drafts.delete(id);
              render();
            });
          }
        }
        break;
    }
  };

  const onChange = (e: Event): void => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.dr) {
      setDraft(t);
      return;
    }
    const k = t.dataset.k;
    if (!k || t.dataset.text !== undefined) return;
    const row = rowById(k);
    if (row) void commit(row, t.type === "checkbox" ? t.checked : t.value);
  };

  const onInput = (e: Event): void => {
    const t = e.target as HTMLInputElement;
    if (t === qInput) {
      query = t.value;
      render();
    } else if (t.dataset.dr && t.tagName === "INPUT") setDraft(t);
  };

  const onFocusOut = (e: Event): void => {
    const t = e.target as HTMLInputElement;
    if (t.dataset?.k && t.dataset.text !== undefined) commitText(t);
  };

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLInputElement;
    if (t === qInput && e.key === "ArrowDown") {
      const f = rowsEl.querySelector<El>(".nc-setrow input:not([type=hidden]),.nc-setrow select,.nc-setrow button");
      if (f) {
        e.preventDefault();
        f.focus();
      }
      return;
    }
    if (t.dataset?.k && t.dataset.text !== undefined) {
      if (e.key === "Enter") {
        e.preventDefault();
        commitText(t);
      } else if (e.key === "Escape" && t.value !== t.dataset.orig) {
        e.preventDefault();
        e.stopPropagation();
        t.value = t.dataset.orig ?? "";
      }
    }
  };

  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (root.ownerDocument.querySelector("dialog[open]")) return;
    const t = e.target as El | null;
    if (t === qInput) {
      if (qInput.value) {
        e.preventDefault();
        qInput.value = "";
        query = "";
        render();
        return;
      }
    } else if (t?.closest?.(".nc-draft")) return;
    void closeSettings();
  };

  const onFocus = (): void => {
    void reloadConfig().catch(() => {});
    void loadApprovals();
  };

  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  root.addEventListener("focusout", onFocusOut);
  root.addEventListener("keydown", onKey as EventListener);
  root.ownerDocument.addEventListener("keydown", onEscape as EventListener);
  globalThis.addEventListener?.("focus", onFocus);

  /* ---------- wiring ---------- */
  const unsubs: (() => void)[] = [
    config.subscribe(render),
    schema.subscribe(render),
    settingsPages.subscribe(() => {
      if (!known(page)) {
        const first = topPages()[0]?.id;
        if (first) showPage(first);
      } else render();
    }),
    configError.subscribe(syncConfigError),
    route.subscribe((r) => {
      if (r.view !== "settings") return;
      const p = r.params.get("page");
      if (known(p) && p !== page) showPage(p);
    }),
    onTopic("config", () => {
      const before = JSON.stringify(config.get());
      void reloadConfig()
        .catch(() => {})
        .then(() => {
          if (dead || inflight > 0 || JSON.stringify(config.get()) === before) return;
          banner = true;
          drafts.clear();
          renderBanner();
          render();
        });
    }),
  ];

  const wanted = route.get().params.get("page");
  const start = known(wanted) ? wanted : known(lastPage) ? lastPage : topPages()[0]?.id;
  if (start) showPage(start);
  else render();
  syncConfigError();
  void reloadConfig()
    .catch(() => {})
    .then(() => {
      captureRunning();
      render();
    });
  void loadApprovals();

  return () => {
    dead = true;
    clearTimeout(bannerTimer);
    root.removeEventListener("click", onClick);
    root.removeEventListener("change", onChange);
    root.removeEventListener("input", onInput);
    root.removeEventListener("focusout", onFocusOut);
    root.removeEventListener("keydown", onKey as EventListener);
    root.ownerDocument.removeEventListener("keydown", onEscape as EventListener);
    globalThis.removeEventListener?.("focus", onFocus);
    for (const u of unsubs) u();
    for (const c of customCleanups) c();
    hostCleanup?.();
    for (const key of [...errorKeys]) notify.errorBar(key, undefined);
    root.innerHTML = "";
  };
}
