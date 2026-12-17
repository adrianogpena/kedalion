import type { SiteKnowledge, SiteTarget } from "@kedalion/contract/browser";
import { setting } from "../../../ui/src/core/config";
import { RpcError } from "../../../ui/src/core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../../../ui/src/core/services";
import { effect } from "../../../ui/src/core/signal";
import { call as apiCall, type BrowserCall } from "../api";
import { browserKnowledgeStrings as S } from "@kedalion/strings";
import "../css/knowledge.css";

const ERR_KEY = "browser.settings";
const REFUSALS = ["invalid", "forbidden", "notfound"];
const TARGET_KINDS = ["text", "selector", "label"] as const;

export type KnowledgeDeps = { call?: BrowserCall; notify?: Pick<Notify, "notice" | "errorBar">; ask?: Pick<Ask, "confirm"> };

type Kind = "note" | "target" | "extractor";
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** `scheme://host[:port]` with `*` as a wildcard, like the server's matcher. */
export function originOnList(sites: readonly string[], origin: string): boolean {
  return sites.some((pattern) => {
    const parts = pattern
      .trim()
      .split("*")
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${parts.join(".*")}$`, "i").test(origin);
  });
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(text: string, label = ""): HTMLButtonElement {
  const el = make("button", "nc-btn", text);
  el.type = "button";
  el.dataset.size = "sm";
  el.dataset.variant = "quiet";
  if (label) el.setAttribute("aria-label", label);
  return el;
}

function textInput(label: string, placeholder = ""): HTMLInputElement {
  const el = make("input", "nc-input");
  el.setAttribute("aria-label", label);
  el.placeholder = placeholder;
  el.autocomplete = "off";
  el.spellcheck = false;
  return el;
}

function errorLine(): HTMLSpanElement {
  const el = make("span", "nc-field-error");
  el.setAttribute("role", "alert");
  return el;
}

interface Editor {
  error: HTMLElement;
  /** A value from the server; text the user has not saved stays. */
  server(value: string): void;
  disable(off: boolean): void;
  kill(): void;
}

/** One saved value: blur or Enter (Ctrl+Enter in a textarea) saves, Esc reverts, an error keeps the text. */
function makeEditor(controls: Control[], read: () => string, write: (v: string) => void, save: (v: string) => Promise<void>): Editor {
  const error = errorLine();
  let orig: string | undefined;
  let sending: string | undefined;
  let dead = false;

  const commit = async (): Promise<void> => {
    if (dead) return;
    const value = read();
    if (value === orig) {
      error.textContent = "";
      return;
    }
    if (value === sending) return;
    sending = value;
    try {
      await save(value);
      error.textContent = "";
    } catch (e) {
      error.textContent = messageOf(e);
    } finally {
      sending = undefined;
    }
  };

  for (const control of controls) {
    if (control.tagName === "SELECT") control.addEventListener("change", () => void commit());
    else control.addEventListener("focusout", () => void commit());
    control.addEventListener("keydown", (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === "Escape" && orig !== undefined && read() !== orig) {
        e.preventDefault();
        e.stopPropagation();
        write(orig);
        error.textContent = "";
      } else if (e.key === "Enter" && control.tagName !== "SELECT" && (control.tagName !== "TEXTAREA" || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void commit();
      }
    });
  }

  return {
    error,
    server(value) {
      const clean = orig === undefined || read() === orig || read() === sending;
      orig = value;
      if (clean) write(value);
    },
    disable(off) {
      for (const control of controls) control.disabled = off;
    },
    kill() {
      dead = true;
    },
  };
}

interface Entry {
  el: HTMLElement;
  name: string;
  editor: Editor;
  update(data: unknown): void;
}

interface Site {
  el: HTMLDetailsElement;
  summary: HTMLElement;
  counts: HTMLElement;
  off: HTMLElement;
  lists: Record<Kind, { box: HTMLElement; entries: Map<string, Entry> }>;
  add: (HTMLInputElement | HTMLButtonElement)[];
}

/** Keeps the nodes of a keyed list in place, so focus and unsaved text survive a reload. */
function sync<T, N extends { el: HTMLElement }>(
  parent: HTMLElement,
  nodes: Map<string, N>,
  items: T[],
  keyOf: (item: T) => string,
  create: (item: T) => N,
  update: (node: N, item: T) => void,
  drop: (node: N) => void,
): void {
  const keys = new Set(items.map(keyOf));
  for (const [key, node] of nodes) {
    if (keys.has(key)) continue;
    nodes.delete(key);
    drop(node);
    node.el.remove();
  }
  let prev: HTMLElement | undefined;
  for (const item of [...items].sort((a, b) => keyOf(a).localeCompare(keyOf(b)))) {
    const key = keyOf(item);
    let node = nodes.get(key);
    if (!node) {
      node = create(item);
      nodes.set(key, node);
      parent.insertBefore(node.el, prev ? prev.nextSibling : parent.firstChild);
    }
    update(node, item);
    prev = node.el;
  }
}

/** The Site knowledge group of the Browser page, under the key rows. Spec: browser.md L178-189, L229-231. */
export function mountSiteKnowledge(el: HTMLElement, deps: KnowledgeDeps = {}): () => void {
  const call = deps.call ?? apiCall;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;

  const root = make("section", "nc-setrows br-kn");
  root.setAttribute("aria-label", S.title);
  const search = textInput(S.search, S.search);
  search.type = "search";
  const status = make("p", "br-kn-muted");
  status.setAttribute("role", "status");
  const list = make("div");
  root.append(make("h3", "nc-label", S.title), search, status, list);
  el.append(root);

  let data: SiteKnowledge[] = [];
  let state: "loading" | "ok" | "failed" = "loading";
  let allowList: string[] = [];
  let seq = 0;
  let gone = false;
  let queue: Promise<unknown> = Promise.resolve();
  const sites = new Map<string, Site>();

  /** Writes run one after the other, so a delete never overtakes the save that the same click started. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };

  async function load(): Promise<void> {
    const mine = ++seq;
    try {
      const res = await call("site.list", {});
      if (gone || mine !== seq) return;
      data = res.origins;
      if (state === "failed") out.errorBar(ERR_KEY, undefined);
      state = "ok";
      sync(list, sites, data, (s) => s.origin, createSite, updateSite, killSite);
    } catch (e) {
      if (gone || mine !== seq) return;
      state = "failed";
      out.errorBar(ERR_KEY, S.loadFailed(messageOf(e)));
    }
    apply();
  }

  async function set(kind: Kind, origin: string, name: string, value: unknown): Promise<void> {
    await serial(() => call("site.set", { kind, origin, name, value }));
    if (!gone) void load();
  }

  async function remove(input: { kind?: Kind; origin: string; name?: string }, pressed: HTMLButtonElement): Promise<number | undefined> {
    pressed.disabled = true;
    try {
      const res = await serial(() => call("site.remove", input));
      if (gone) return res.removed;
      await load();
      const active = document.activeElement;
      if (!active || active === document.body || active === pressed) (sites.get(input.origin)?.summary ?? search).focus();
      return res.removed;
    } catch (e) {
      const message = messageOf(e);
      if (e instanceof RpcError && REFUSALS.includes(e.kind)) out.notice(message);
      else out.errorBar(ERR_KEY, S.deleteFailed(message));
      return undefined;
    } finally {
      pressed.disabled = false;
    }
  }

  async function removeAll(origin: string, pressed: HTMLButtonElement): Promise<void> {
    const answer = await ask.confirm({ title: S.deleteAllTitle, message: S.deleteAllMessage(origin), ok: S.deleteAllOk, danger: true });
    if (!answer.ok || gone) return;
    const removed = await remove({ origin }, pressed);
    if (removed !== undefined) out.notice(S.deletedAll(removed, origin));
  }

  function entryRow(kind: Kind, origin: string, name: string, controls: Control[], editor: Editor): HTMLElement {
    const row = make("div", "br-kn-entry");
    row.dataset.kind = kind;
    row.dataset.name = name;
    const del = button(S.delete, S.deleteEntry(name));
    del.addEventListener("click", () => {
      editor.kill();
      void remove({ kind, origin, name }, del);
    });
    row.append(make("span", "br-kn-name", name), ...controls, del, editor.error);
    return row;
  }

  function noteEntry(origin: string, name: string): Entry {
    const input = textInput(S.noteText(name));
    const editor = makeEditor(
      [input],
      () => input.value,
      (v) => (input.value = v),
      (v) => set("note", origin, name, v),
    );
    const el = entryRow("note", origin, name, [input], editor);
    return { el, name, editor, update: (d) => editor.server((d as { text: string }).text) };
  }

  function targetEntry(origin: string, name: string): Entry {
    const select = make("select", "nc-input br-kn-kind");
    select.setAttribute("aria-label", S.targetKind(name));
    for (const k of TARGET_KINDS) {
      const option = make("option", "", S.kinds[k]);
      option.value = k;
      select.append(option);
    }
    const input = textInput(S.targetValue(name));
    const editor = makeEditor(
      [select, input],
      () => `${select.value}\n${input.value}`,
      (v) => {
        const at = v.indexOf("\n");
        select.value = v.slice(0, at);
        input.value = v.slice(at + 1);
      },
      (v) => {
        const at = v.indexOf("\n");
        return set("target", origin, name, { [v.slice(0, at)]: v.slice(at + 1) });
      },
    );
    const el = entryRow("target", origin, name, [select, input], editor);
    return {
      el,
      name,
      editor,
      update(d) {
        const t = d as SiteTarget;
        const kind = TARGET_KINDS.find((k) => t[k] !== undefined) ?? "text";
        editor.server(`${kind}\n${t[kind] ?? ""}`);
      },
    };
  }

  function extractorEntry(origin: string, name: string): Entry {
    const area = make("textarea", "nc-input br-kn-json");
    area.setAttribute("aria-label", S.fields(name));
    area.spellcheck = false;
    const editor = makeEditor(
      [area],
      () => area.value,
      (v) => {
        area.value = v;
        area.rows = Math.min(14, Math.max(3, v.split("\n").length));
      },
      async (v) => {
        let fields: unknown;
        try {
          fields = JSON.parse(v);
        } catch (e) {
          throw new Error(S.invalidJson(messageOf(e)));
        }
        await set("extractor", origin, name, fields);
      },
    );
    const el = entryRow("extractor", origin, name, [area], editor);
    return { el, name, editor, update: (d) => editor.server(JSON.stringify((d as { fields: unknown[] }).fields, null, 2)) };
  }

  function addNoteForm(origin: string): { el: HTMLElement; controls: (HTMLInputElement | HTMLButtonElement)[] } {
    const form = make("div", "br-kn-add");
    const name = textInput(S.newName, S.namePlaceholder);
    const text = textInput(S.newText, S.textPlaceholder);
    const add = button(S.add);
    const error = errorLine();
    let busy = false;
    const submit = async (): Promise<void> => {
      if (busy || add.disabled || (!name.value && !text.value)) return;
      busy = true;
      try {
        await set("note", origin, name.value.trim(), text.value);
        name.value = "";
        text.value = "";
        error.textContent = "";
      } catch (e) {
        error.textContent = messageOf(e);
      } finally {
        busy = false;
      }
    };
    add.addEventListener("click", () => void submit());
    for (const input of [name, text]) {
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        void submit();
      });
    }
    form.append(name, text, add, error);
    return { el: form, controls: [name, text, add] };
  }

  function createSite({ origin }: SiteKnowledge): Site {
    const details = make("details", "nc-fold br-kn-site");
    details.dataset.origin = origin;
    const summary = make("summary");
    summary.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-right"/></svg>';
    const counts = make("span", "nc-fold-note");
    summary.append(make("h3", "br-kn-origin", origin.startsWith("profile:") ? origin.slice(8) : origin), counts);
    const body = make("div", "nc-fold-body");
    const off = make("p", "br-kn-muted br-kn-off", S.offList);
    const section = (title: string) => {
      const wrap = make("div", "br-kn-group");
      const box = make("div");
      wrap.append(make("h4", "nc-label", title), box);
      body.append(wrap);
      return { wrap, box, entries: new Map<string, Entry>() };
    };
    body.append(off);
    const note = section(S.notes);
    const form = addNoteForm(origin);
    note.wrap.append(form.el);
    const target = section(S.targets);
    const extractor = section(S.extractors);
    const all = button(S.deleteAll);
    all.addEventListener("click", () => void removeAll(origin, all));
    body.append(all);
    details.append(summary, body);
    return { el: details, summary, counts, off, lists: { note, target, extractor }, add: form.controls };
  }

  function updateSite(site: Site, k: SiteKnowledge): void {
    site.counts.textContent = S.counts(k.notes.length, k.targets.length, k.extractors.length);
    const fill = <T extends { name: string }>(kind: Kind, items: T[], create: (origin: string, name: string) => Entry) => {
      const { box, entries } = site.lists[kind];
      sync(
        box,
        entries,
        items,
        (i) => i.name,
        (i) => create(k.origin, i.name),
        (entry, i) => entry.update(i),
        (entry) => entry.editor.kill(),
      );
    };
    fill("note", k.notes, noteEntry);
    fill("target", k.targets, targetEntry);
    fill("extractor", k.extractors, extractorEntry);
  }

  function killSite(site: Site): void {
    for (const { entries } of Object.values(site.lists)) for (const entry of entries.values()) entry.editor.kill();
  }

  /** Search filter, learning list state and the status line. */
  function apply(): void {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const [origin, site] of sites) {
      const whole = origin.toLowerCase().includes(q);
      let hits = 0;
      const allowed = originOnList(allowList, origin);
      for (const { entries } of Object.values(site.lists)) {
        for (const entry of entries.values()) {
          const hit = entry.name.toLowerCase().includes(q);
          if (hit) hits++;
          entry.el.hidden = !whole && !hit;
          entry.editor.disable(!allowed);
        }
      }
      for (const control of site.add) control.disabled = !allowed;
      site.off.hidden = allowed;
      site.el.hidden = !whole && hits === 0;
      if (!site.el.hidden) shown++;
    }
    let text = "";
    if (state === "loading") text = S.loading;
    else if (state === "ok" && data.length === 0) text = S.empty;
    else if (state === "ok" && shown === 0) text = S.noMatch;
    status.textContent = text;
    status.hidden = !text;
  }

  search.addEventListener("input", apply);
  const stop = effect(() => {
    allowList = setting<string[] | undefined>("browser.knowledgeSites") ?? [];
    apply();
  });
  void load();

  return () => {
    gone = true;
    stop();
    for (const site of sites.values()) killSite(site);
    out.errorBar(ERR_KEY, undefined);
    root.remove();
  };
}
