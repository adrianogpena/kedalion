import { html, raw } from "@kedalion/nocturne/escaping.js";
import { config, saveSetting, setting } from "../core/config";
import { views } from "../core/registry";
import { RpcError } from "../core/rpc";
import { ask, notify } from "../core/services";
import { chordFromEvent, normalizeBinding } from "../keys/chords";
import { catalogBindings, conflictsOf, MAX_BINDINGS, type EffectiveBinding } from "../keys/bindings";
import { uiSettingsPagesStrings as P } from "@kedalion/strings";
import { createRecorder, type Recorder } from "./recorder";

const K = P.kb;
const ERR_KEY = "settings.keybindings";
type El = HTMLElement;
type Editing = { id: string; index: number; rec: Recorder; existing: boolean };

const icon = (name: string) => raw(`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`);

const KEYBOARD_ICON = `<svg class="nc-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM4 7h.01M6.5 7h.01M9 7h.01M11.5 7h.01M4.5 9.5h7"/></svg>`;

function scopeLabel(scope: string): string {
  if (scope === "global") return K.scopeGlobal;
  return views.get().find((v) => v.id === scope)?.title ?? scope;
}

function showChord(text: string): string {
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform ?? "");
  return mac ? text.replace(/Meta/g, "⌘").replace(/Alt/g, "⌥") : text;
}

function userMap(): Record<string, unknown> {
  const k = config.get().keybindings;
  return typeof k === "object" && k !== null && !Array.isArray(k) ? { ...(k as Record<string, unknown>) } : {};
}

function defaultsOf(e: EffectiveBinding): string[] {
  const out: string[] = [];
  for (const k of e.cmd.keys ?? []) {
    const b = normalizeBinding(k);
    if (b) out.push(b);
  }
  return out;
}

function conflictsOfRow(e: EffectiveBinding): EffectiveBinding | undefined {
  for (const b of e.bindings) {
    const c = conflictsOf(b.join(" "), e.scope, { selfId: e.id, focus: e.focus })[0];
    if (c) return c;
  }
  return undefined;
}

/** The Keybindings editor: every declared command by scope, a filter, a recorder and per-row reset. */
export function mountKeybindings(host: HTMLElement): () => void {
  let query = "";
  let keyFilter: string | undefined;
  let editing: Editing | undefined;
  let dead = false;

  host.innerHTML = String(html`<section class="sp-kb" aria-label="${K.title}">
    <div class="sp-bar"><span class="nc-input-wrap" data-start>${icon("search")}<input class="nc-input" id="sp-kb-q" type="search" autocomplete="off" placeholder="${K.filterPlaceholder}" aria-label="${K.filterLabel}"></span><button class="nc-btn" data-icon data-size="sm" type="button" data-act="kb-capture" title="${K.filterByKeysTitle}" aria-label="${K.filterByKeys}">${raw(KEYBOARD_ICON)}</button><button class="nc-btn" data-icon data-variant="quiet" data-size="sm" type="button" data-act="kb-clearkey" aria-label="${K.filterByKeysClear}" hidden>${icon("x")}</button><button class="nc-btn" data-size="sm" type="button" data-act="kb-resetall">${K.resetAll}</button></div>
    <div class="sp-kb-list" id="sp-kb-list" role="list"></div><div id="sp-kb-rec"></div></section>`);
  const q = <T extends El>(sel: string): T => host.querySelector(sel) as T;
  const listEl = q("#sp-kb-list");
  const recEl = q("#sp-kb-rec");
  const qInput = q<HTMLInputElement>("#sp-kb-q");
  const captureBtn = q<HTMLButtonElement>('[data-act="kb-capture"]');
  const clearKeyBtn = q<HTMLButtonElement>('[data-act="kb-clearkey"]');
  let capturing = false;
  function setCapture(on: boolean): void {
    capturing = on;
    captureBtn.innerHTML = on ? K.filterByKeysActive : keyFilter !== undefined ? `${KEYBOARD_ICON}${String(html`${showChord(keyFilter)}`)}` : KEYBOARD_ICON;
    captureBtn.setAttribute("aria-label", on ? K.filterByKeysActive : keyFilter !== undefined ? K.filterByKeysSet(showChord(keyFilter)) : K.filterByKeys);
    captureBtn.toggleAttribute("data-active", on);
    captureBtn.toggleAttribute("data-icon", !on && keyFilter === undefined);
    captureBtn.toggleAttribute("data-set", !on && keyFilter !== undefined);
    clearKeyBtn.hidden = keyFilter === undefined;
  }
  const resetAllBtn = q<HTMLButtonElement>('[data-act="kb-resetall"]');

  function rowHtml(e: EffectiveBinding) {
    const conf = conflictsOfRow(e);
    const chords = e.bindings.map(
      (b, i) =>
        html`<button class="nc-chord" type="button" data-act="kb-edit" data-id="${e.id}" data-i="${i}" aria-label="${K.rebind(showChord(b.join(" ")), e.title)}">${showChord(b.join(" "))}</button>`,
    );
    return html`<div class="nc-setrow" role="listitem" data-cmd="${e.id}" ${e.overridden ? raw("data-modified") : ""} ${conf ? raw("data-conflict") : ""}>
      <span class="nc-setrow-name">${e.title}</span><small class="nc-setrow-note"><span class="nc-kb-id">${e.id}</span></small>
      <span class="nc-setrow-ctl nc-kb-keys">${chords}${e.bindings.length < MAX_BINDINGS ? html`<button class="nc-chord" type="button" data-act="kb-edit" data-id="${e.id}" data-i="${e.bindings.length}" aria-label="${K.add(e.title)}">+</button>` : ""}</span>
      ${e.overridden ? html`<button class="nc-btn nc-setrow-reset" data-icon data-variant="quiet" data-size="sm" type="button" data-act="kb-reset" data-id="${e.id}" aria-label="${K.reset(e.title)}">${icon("undo")}</button>` : ""}
      <div class="nc-setrow-extra">${conf ? html`<span class="nc-kb-warn">${K.conflictsWith(conf.title, scopeLabel(conf.scope))}</span>` : ""}</div></div>`;
  }

  function renderList(): void {
    const all = catalogBindings().get();
    const t = query.trim().toLowerCase();
    const hits = all
      .filter((e) => (keyFilter === undefined || e.bindings.some((b) => b.join(" ") === keyFilter)) && (!t || `${e.title} ${e.id} ${scopeLabel(e.scope)} ${e.bindings.map((b) => b.join(" ")).join(" ")}`.toLowerCase().includes(t)))
      .sort((a, b) => (a.scope === "global" ? -1 : b.scope === "global" ? 1 : scopeLabel(a.scope).localeCompare(scopeLabel(b.scope))));
    resetAllBtn.disabled = !all.some((e) => e.overridden);
    if (hits.length === 0) {
      listEl.innerHTML = String(html`<p class="sp-faint" style="padding:var(--sp-3)">${K.noMatch}</p>`);
      return;
    }
    const groups: { scope: string; list: EffectiveBinding[] }[] = [];
    for (const e of hits) {
      let g = groups[groups.length - 1];
      if (!g || g.scope !== e.scope) groups.push((g = { scope: e.scope, list: [] }));
      g.list.push(e);
    }
    listEl.innerHTML = String(
      html`${groups.map((g) => html`<section class="nc-setrows nc-cq" data-resettable role="group" aria-label="${scopeLabel(g.scope)}"><h3 class="nc-label">${scopeLabel(g.scope)}</h3>${g.list.map(rowHtml)}</section>`)}`,
    );
  }

  function renderRec(): void {
    if (!editing) {
      recEl.innerHTML = "";
      return;
    }
    const e = catalogBindings().get().find((x) => x.id === editing!.id);
    if (!e) {
      editing = undefined;
      recEl.innerHTML = "";
      return;
    }
    const { rec, existing, index } = editing;
    const b = rec.value();
    const conf = b ? conflictsOf(b, e.scope, { selfId: e.id, focus: e.focus })[0] : undefined;
    const cur = e.bindings[index]?.join(" ") ?? "";
    const shown = b ? showChord(b) : rec.removed() ? K.recRemoved : existing ? showChord(cur) : K.recPress;
    const activeId = (host.ownerDocument.activeElement as El | null)?.id;
    recEl.innerHTML = String(html`<div class="nc-keyrec" role="group" aria-label="${existing ? K.recTitleRebind(e.title) : K.recTitleAdd(e.title)}">
      <p class="sp-muted">${K.recHelp(Number(setting("keyboard.chordTimeout")))}</p>
      <div class="nc-keyrec-box" id="sp-kb-box" tabindex="0" aria-live="polite">${shown}</div>
      <small class="nc-keyrec-note" role="status" ${conf ? raw('data-tone="warn"') : ""}>${conf ? K.recAlso(conf.title, scopeLabel(conf.scope)) : ""}</small>
      <div class="nc-field"><label for="sp-kb-type">${K.recType}</label><input class="nc-input" id="sp-kb-type" value="${rec.typed()}" placeholder="${K.recTypePlaceholder}" autocomplete="off">${rec.typedInvalid() ? html`<span class="nc-field-error" role="alert">${K.recInvalid}</span>` : ""}</div>
      <div class="sp-bar"><button class="nc-btn" type="button" data-act="kb-cancel">${K.cancel}</button><button class="nc-btn" data-variant="primary" type="button" data-act="kb-save" ${rec.typedInvalid() ? raw("disabled") : ""}>${K.save}</button></div></div>`);
    if (activeId === "sp-kb-type") {
      const t = q<HTMLInputElement>("#sp-kb-type");
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
    } else q("#sp-kb-box").focus();
  }

  const renderAll = (): void => {
    if (dead) return;
    renderList();
    if (editing) {
      const e = catalogBindings().get().find((x) => x.id === editing!.id);
      if (!e) {
        editing = undefined;
        renderRec();
      }
    }
  };

  async function persist(map: Record<string, unknown>): Promise<boolean> {
    notify.errorBar(ERR_KEY, undefined);
    try {
      await saveSetting({ keybindings: map });
      return true;
    } catch (e) {
      notify.errorBar(ERR_KEY, `keybindings: ${e instanceof RpcError ? e.message : K.saveFailed}`);
      return false;
    }
  }

  async function saveList(id: string, list: string[]): Promise<boolean> {
    const e = catalogBindings().get().find((x) => x.id === id);
    if (!e) return false;
    if (list.length > MAX_BINDINGS) {
      notify.errorBar(ERR_KEY, `keybindings: ${K.tooMany}`);
      return false;
    }
    const map = userMap();
    if (JSON.stringify(list) === JSON.stringify(defaultsOf(e))) delete map[id];
    else map[id] = list;
    return persist(map);
  }

  function startEdit(id: string, index: number): void {
    const e = catalogBindings().get().find((x) => x.id === id);
    if (!e) return;
    editing = { id, index, existing: index < e.bindings.length, rec: createRecorder({ timeout: () => Number(setting("keyboard.chordTimeout")), existing: index < e.bindings.length }) };
    renderRec();
  }

  async function saveEdit(): Promise<void> {
    if (!editing || editing.rec.typedInvalid()) return;
    const { id, index, rec, existing } = editing;
    const e = catalogBindings().get().find((x) => x.id === id);
    if (!e) return;
    const list = e.bindings.map((b) => b.join(" "));
    const b = rec.value();
    if (rec.removed() || (!b && existing)) list.splice(index, 1);
    else if (b) list[Math.min(index, list.length)] = b;
    else {
      editing = undefined;
      renderRec();
      return;
    }
    editing = undefined;
    renderRec();
    await saveList(id, list);
  }

  const onClick = (ev: Event): void => {
    const a = (ev.target as El).closest<HTMLButtonElement>("[data-act^='kb-']");
    if (!a || a.disabled) return;
    const id = a.dataset.id ?? "";
    switch (a.dataset.act) {
      case "kb-capture":
        setCapture(!capturing);
        if (capturing) captureBtn.focus();
        break;
      case "kb-clearkey":
        keyFilter = undefined;
        setCapture(false);
        renderList();
        break;
      case "kb-edit":
        startEdit(id, Number(a.dataset.i));
        break;
      case "kb-reset": {
        const e = catalogBindings().get().find((x) => x.id === id);
        if (e) void saveList(id, defaultsOf(e));
        break;
      }
      case "kb-resetall":
        void ask
          .confirm({ title: K.resetAllTitle, message: K.resetAllMessage, ok: K.resetAllOk, danger: true })
          .then((r) => (r.ok ? persist({}) : undefined));
        break;
      case "kb-cancel":
        editing = undefined;
        renderRec();
        break;
      case "kb-save":
        void saveEdit();
        break;
    }
  };

  const onKeydown = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    const t = e.target as El;
    if (capturing) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setCapture(false);
      const chord = chordFromEvent(e);
      if (!chord) return;
      keyFilter = normalizeBinding(chord) ?? chord;
      setCapture(false);
      renderList();
      return;
    }
    if (!editing || !t.closest?.(".nc-keyrec")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      editing = undefined;
      renderRec();
      return;
    }
    if (t.id === "sp-kb-type") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Backspace") {
      editing.rec.backspace();
      renderRec();
      return;
    }
    const chord = chordFromEvent(e);
    if (!chord) return;
    editing.rec.feed(chord);
    renderRec();
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    if (t === qInput) {
      query = t.value;
      renderList();
    } else if (t.id === "sp-kb-type" && editing) {
      editing.rec.type(t.value);
      renderRec();
    }
  };

  host.addEventListener("click", onClick);
  host.addEventListener("keydown", onKeydown, true);
  const onBlur = (): void => {
    if (capturing) setCapture(false);
  };
  captureBtn.addEventListener("blur", onBlur);
  host.addEventListener("input", onInput);
  let queued = false;
  const later = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      renderAll();
    });
  };
  const unsubs = [catalogBindings().subscribe(later), views.subscribe(later)];
  renderList();

  return () => {
    dead = true;
    host.removeEventListener("click", onClick);
    host.removeEventListener("keydown", onKeydown, true);
    host.removeEventListener("input", onInput);
    for (const u of unsubs) u();
    notify.errorBar(ERR_KEY, undefined);
    host.innerHTML = "";
  };
}
