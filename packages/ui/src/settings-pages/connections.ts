import { html, raw } from "@kedalion/nocturne/escaping.js";
import { registerDraftGuard } from "../core/registry";
import { route } from "../core/router";
import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../core/services";
import { uiSettingsDataStrings as D } from "@kedalion/strings";
import { messageOf } from "./info";

const S = D.connections;
const ERR_KEY = "settings.data.connections";
export const MAX_CONNECTIONS = 100;

export type Connection = {
  id: string;
  name: string;
  url: string;
  user: string;
  readOnlyAccount: boolean;
  password: { set: boolean };
  isDefault?: boolean;
};

type TestResult = { ok: true } | { ok: false; code: string; message: string };

export type ConnectionCalls = {
  list(): Promise<Connection[]>;
  save(input: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  setDefault(id: string | null): Promise<unknown>;
  test(input: Record<string, unknown>): Promise<TestResult>;
};

export type ConnectionDeps = {
  calls?: ConnectionCalls;
  notify?: Pick<Notify, "notice" | "errorBar">;
  ask?: Pick<Ask, "confirm">;
};

const post = async <T>(id: string, input: Record<string, unknown>): Promise<T> =>
  (await rpc<RouteShape>(id, input as never)) as T;

export const connectionCalls: ConnectionCalls = {
  list: async () => (await post<{ connections: Connection[] }>("data.connections.list", {})).connections,
  save: (input) => post("data.connections.save", input),
  remove: (id) => post("data.connections.delete", { id }),
  setDefault: (id) => post("data.connections.default", { id }),
  test: (input) => post("data.connections.test", input),
};

type Form = {
  id: string;
  name: string;
  url: string;
  user: string;
  password: string;
  readOnlyAccount: boolean;
  hasPassword: boolean;
};

const formOf = (c?: Connection): Form => ({
  id: c?.id ?? "",
  name: c?.name ?? "",
  url: c?.url ?? "",
  user: c?.user ?? "",
  password: "",
  readOnlyAccount: c?.readOnlyAccount ?? false,
  hasPassword: c?.password.set ?? false,
});

/** An untouched password is not sent, so the stored one stays. */
const credentials = (f: Form): Record<string, unknown> => ({
  ...(f.id ? { id: f.id } : {}),
  url: f.url.trim(),
  user: f.user.trim(),
  ...(f.password ? { password: f.password } : {}),
});

/** Settings > Data > Connections: list, form, test, delete. Returns the cleanup. */
export function mountConnections(host: HTMLElement, deps: ConnectionDeps = {}): () => void {
  const calls = deps.calls ?? connectionCalls;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;

  let list: Connection[] | undefined;
  let form: Form | null = null;
  let orig = "";
  let busy = false;
  let dead = false;
  let testRun = 0;

  const root = document.createElement("div");
  host.append(root);

  const dirty = (): boolean => !!form && JSON.stringify(form) !== orig;

  const part = (sel: string): HTMLElement | null => root.querySelector<HTMLElement>(sel);
  const say = (sel: string, text: string): void => {
    const el = part(sel);
    if (el) el.textContent = text;
  };

  function setBusy(on: boolean): void {
    busy = on;
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-act="test"],[data-act="delete"],[data-act="default"],[type="submit"]')) b.disabled = on;
  }

  const rowHtml = (c: Connection) =>
    html`<div class="sp-line" data-id="${c.id}"><div><span><b>${c.name}</b>${c.readOnlyAccount ? html` <span class="nc-badge" data-variant="quiet">${S.readOnlyChip}</span>` : ""}${c.isDefault ? html` <span class="nc-badge">${S.defaultChip}</span>` : ""}</span><span class="sp-mono sp-faint">${c.user} @ ${c.url}</span></div><div class="sp-actions"><button class="nc-btn" data-size="sm" type="button" data-act="default" data-arg="${c.id}">${c.isDefault ? S.clearDefault : S.setDefault}</button><button class="nc-btn" data-size="sm" type="button" data-act="edit" data-arg="${c.id}">${S.edit}</button><button class="nc-btn" data-size="sm" data-variant="danger" type="button" data-act="delete" data-arg="${c.id}">${S.del}</button></div></div>`;

  const addButton = () => html`<button class="nc-btn" type="button" data-act="add">${S.add}</button>`;

  const listHtml = () =>
    html`<p class="st-intro">${S.intro}</p><p class="st-intro">${S.defaultHint}</p><div class="sp-bar">${addButton()}</div>${
      list === undefined
        ? ""
        : list.length === 0
          ? html`<div class="nc-empty"><h3>${S.empty}</h3>${addButton()}</div>`
          : html`<div class="sp-list">${list.map(rowHtml)}</div>`
    }`;

  const field = (key: "name" | "url" | "user" | "password", label: string, value: string, attrs = "", hint = "") =>
    html`<div class="nc-field"><label for="dc-${key}">${label}</label><input class="nc-input" id="dc-${key}" data-f="${key}" value="${value}" autocomplete="off" spellcheck="false" ${raw(attrs)}>${hint ? html`<span class="nc-field-hint">${hint}</span>` : ""}</div>`;

  const formHtml = (f: Form) =>
    html`<div class="nc-pageform" data-state="form"><form id="dc-form" novalidate aria-labelledby="dc-title"><header class="nc-pageform-head"><button class="nc-btn" type="button" data-variant="quiet" data-act="cancel">${S.title}</button><h3 id="dc-title">${f.id ? S.editTitle : S.addTitle}</h3></header>
<div class="nc-pageform-body nc-stack">${field("name", S.name, f.name)}${field("url", S.url, f.url, `placeholder="${S.urlPlaceholder}"`)}${field("user", S.user, f.user)}
${field("password", S.password, f.password, `type="password" placeholder="${f.hasPassword ? S.passwordSaved : ""}"`, f.hasPassword ? S.passwordHint : "")}
<label class="nc-check"><input type="checkbox" data-f="readOnlyAccount" ${f.readOnlyAccount ? raw("checked") : ""}> ${S.readOnly}<small>${S.readOnlyHint}</small></label></div>
<small class="nc-pageform-msg" id="dc-err" role="alert"></small>
<footer class="nc-pageform-foot"><button class="nc-btn" type="button" data-act="test">${S.test}</button><span class="sp-grow"></span><button class="nc-btn" type="button" data-act="cancel">${S.cancel}</button><button class="nc-btn" data-variant="primary" type="submit">${S.save}</button></footer>
<span class="sp-muted" id="dc-test" role="status"></span></form></div>`;

  function draw(): void {
    if (dead) return;
    root.innerHTML = String(form ? formHtml(form) : listHtml());
    if (busy) setBusy(true);
  }

  function open(next: Form | null): void {
    form = next;
    orig = JSON.stringify(next);
    testRun++;
    draw();
    part(next ? "#dc-name" : '[data-act="add"]')?.focus();
  }

  async function load(): Promise<void> {
    try {
      const next = await calls.list();
      if (dead) return;
      list = next;
      out.errorBar(ERR_KEY, undefined);
    } catch (e) {
      if (dead) return;
      out.errorBar(ERR_KEY, S.loadFailed(messageOf(e)));
    }
    if (!form) draw();
  }

  async function leave(): Promise<void> {
    if (dirty()) {
      const r = await ask.confirm({ title: D.discardTitle, message: D.discardMessage, ok: D.discard, danger: true });
      if (!r.ok || dead) return;
    }
    open(null);
    void load();
  }

  function invalidReason(f: Form): string {
    const name = f.name.trim().toLowerCase();
    if (!name) return S.enterName;
    if (!f.url.trim()) return S.enterUrl;
    if (list?.some((c) => c.id !== f.id && c.name.toLowerCase() === name)) return S.duplicateName;
    if (!f.id && (list?.length ?? 0) >= MAX_CONNECTIONS) return S.tooMany;
    return "";
  }

  /** A refused value is one line in the form; a failure of the server goes to the error bar. */
  function refused(e: unknown): void {
    if (e instanceof RpcError && e.kind === "invalid") {
      say("#dc-err", e.code === "duplicateName" ? S.duplicateName : e.code === "tooManyRecords" ? S.tooMany : e.message);
    } else out.errorBar(ERR_KEY, messageOf(e));
  }

  async function save(): Promise<void> {
    const f = form;
    if (!f || busy) return;
    const reason = invalidReason(f);
    say("#dc-err", reason);
    if (reason) return;
    setBusy(true);
    try {
      await calls.save({ ...credentials(f), name: f.name.trim(), readOnlyAccount: f.readOnlyAccount });
      setBusy(false);
      if (dead) return;
      out.errorBar(ERR_KEY, undefined);
      out.notice(S.savedNotice);
      if (form === f) open(null);
      void load();
    } catch (e) {
      setBusy(false);
      if (!dead) refused(e);
    }
  }

  async function test(): Promise<void> {
    const f = form;
    if (!f || busy) return;
    const run = ++testRun;
    say("#dc-err", "");
    say("#dc-test", "");
    setBusy(true);
    try {
      const r = await calls.test(credentials(f));
      if (!dead && run === testRun) say("#dc-test", r.ok ? S.connected : r.message);
    } catch (e) {
      if (!dead && run === testRun) refused(e);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string): Promise<void> {
    const c = list?.find((x) => x.id === id);
    if (!c || busy) return;
    const r = await ask.confirm({ title: S.deleteTitle(c.name), message: S.deleteMessage, ok: S.del, danger: true });
    if (!r.ok || dead) return;
    setBusy(true);
    try {
      await calls.remove(c.id);
      out.errorBar(ERR_KEY, undefined);
      out.notice(S.deletedNotice);
    } catch (e) {
      out.errorBar(ERR_KEY, messageOf(e));
      setBusy(false);
      return;
    }
    setBusy(false);
    void load();
  }

  async function toggleDefault(id: string): Promise<void> {
    const c = list?.find((x) => x.id === id);
    if (!c || busy) return;
    const next = c.isDefault ? null : c.id;
    setBusy(true);
    try {
      await calls.setDefault(next);
      out.errorBar(ERR_KEY, undefined);
      out.notice(next ? S.defaultSetNotice(c.name) : S.defaultClearedNotice);
    } catch (e) {
      out.errorBar(ERR_KEY, messageOf(e));
    }
    setBusy(false);
    void load();
  }

  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    const id = b.dataset.arg ?? "";
    switch (b.dataset.act) {
      case "add":
        open(formOf());
        break;
      case "edit": {
        const c = list?.find((x) => x.id === id);
        if (c) open(formOf(c));
        break;
      }
      case "cancel":
        void leave();
        break;
      case "test":
        void test();
        break;
      case "delete":
        void remove(id);
        break;
      case "default":
        void toggleDefault(id);
        break;
    }
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    const k = t.dataset.f as keyof Form | undefined;
    if (!k || !form) return;
    const value = k === "readOnlyAccount" ? t.checked : t.value;
    if (form[k] === value) return;
    (form as Record<keyof Form, string | boolean>)[k] = value;
    testRun++;
    say("#dc-test", "");
  };

  const onSubmit = (ev: Event): void => {
    ev.preventDefault();
    void save();
  };

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || ev.defaultPrevented || !form) return;
    ev.preventDefault();
    void leave();
  };

  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("change", onInput);
  root.addEventListener("submit", onSubmit);
  root.addEventListener("keydown", onKey as EventListener);

  const offGuard = registerDraftGuard({ dirty, discard: () => open(null) });
  /** Settings stays mounted while closed, so the page reloads when it is shown again. */
  let shown = route.get().view === "settings";
  const offRoute = route.subscribe((r) => {
    const now = r.view === "settings";
    if (now && !shown) void load();
    shown = now;
  });

  draw();
  void load();

  return () => {
    dead = true;
    offGuard();
    offRoute();
    out.errorBar(ERR_KEY, undefined);
    root.remove();
  };
}
