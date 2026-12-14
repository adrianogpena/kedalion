import { envTable } from "@kedalion/nocturne/env-variables-table.js";
import { html } from "@kedalion/nocturne/escaping.js";
import { registerDraftGuard } from "../core/registry";
import { route } from "../core/router";
import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../core/services";
import { settingsDataStrings as D } from "../strings/settings-data";
import { messageOf } from "./info";

const S = D.environments;
const ERR_KEY = "settings.data.environments";
export const MAX_ENVIRONMENTS = 100;

export type EnvironmentVariable = { name: string; value: string; secret: boolean; enabled: boolean; set?: boolean };
export type Environment = { id: string; name: string; hosts: string[]; vars: EnvironmentVariable[] };

export type EnvironmentCalls = {
  list(): Promise<Environment[]>;
  save(input: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  test(id: string): Promise<{ ok: boolean; message: string }>;
};

export type EnvironmentDeps = {
  calls?: EnvironmentCalls;
  notify?: Pick<Notify, "notice" | "errorBar">;
  ask?: Pick<Ask, "confirm">;
};

const post = async <T>(id: string, input: Record<string, unknown>): Promise<T> =>
  (await rpc<RouteShape>(id, input as never)) as T;

export const environmentCalls: EnvironmentCalls = {
  list: async () => (await post<{ environments: Environment[] }>("data.environments.list", {})).environments,
  save: (input) => post("data.environments.save", input),
  remove: (id) => post("data.environments.delete", { id }),
  test: (id) => post("data.environments.test", { id }),
};

/** A row of the variable table. `value` of a secret holds only what was typed; `from` is its stored name. */
type Row = { name: string; value: string; secret: boolean; on: boolean; set: boolean; replace: boolean; from?: string };
type Form = { id: string; name: string; hosts: string; vars: Row[] };

const blankRow = (): Row => ({ name: "", value: "", secret: false, on: true, set: false, replace: false });

const formOf = (e?: Environment): Form => ({
  id: e?.id ?? "",
  name: e?.name ?? "",
  hosts: e?.hosts.join("\n") ?? "",
  vars: e
    ? e.vars.map((v) => ({
        name: v.name,
        value: v.secret ? "" : v.value,
        secret: v.secret,
        on: v.enabled,
        set: v.set ?? false,
        replace: false,
        from: v.name,
      }))
    : [blankRow()],
});

const snapshot = (f: Form | null): string => JSON.stringify(f, (k, v: unknown) => (k === "replace" ? undefined : v));
const hostLines = (text: string): string[] => text.split("\n").map((h) => h.trim()).filter(Boolean);
const filled = (rows: Row[]): Row[] => rows.filter((v) => v.name.trim() || v.value || v.set);

/** A stored secret is kept by leaving `value` out; a secret without one is sent empty, which removes any old entry. */
function varInput(v: Row): Record<string, unknown> {
  const base = { name: v.name.trim(), secret: v.secret, enabled: v.on };
  if (!v.secret || v.value || !v.set) return { ...base, value: v.value };
  return v.from && v.from !== base.name ? { ...base, from: v.from } : base;
}

/** Settings > Data > Environments: list, form with the variable table, test, delete. Returns the cleanup. */
export function mountEnvironments(host: HTMLElement, deps: EnvironmentDeps = {}): () => void {
  const calls = deps.calls ?? environmentCalls;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;

  let list: Environment[] | undefined;
  let form: Form | null = null;
  let orig = "";
  let busy = false;
  let dead = false;
  let testRun = 0;

  const root = document.createElement("div");
  host.append(root);

  const dirty = (): boolean => !!form && snapshot(form) !== orig;

  const part = <T extends HTMLElement = HTMLElement>(sel: string): T | null => root.querySelector<T>(sel);
  const say = (sel: string, text: string): void => {
    const el = part(sel);
    if (el) el.textContent = text;
  };

  /** Button states and the no-host line, after any change. */
  function sync(): void {
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-act="delete"],[type="submit"]')) b.disabled = busy;
    const t = part<HTMLButtonElement>('[data-act="test"]');
    if (t) {
      const unsaved = !form?.id || dirty();
      t.disabled = busy || unsaved;
      t.title = unsaved ? S.testSavedOnly : "";
    }
    const warn = part("#de-nohost");
    if (warn && form) warn.textContent = form.vars.some((v) => v.secret) && hostLines(form.hosts).length === 0 ? S.noHost : "";
  }

  function changed(): void {
    testRun++;
    say("#de-test", "");
    sync();
  }

  const rowHtml = (e: Environment) =>
    html`<div class="sp-line" data-id="${e.id}"><div><b>${e.name}</b><span class="sp-mono sp-faint">${e.hosts.join(", ") || S.noHosts}</span></div><div class="sp-actions"><button class="nc-btn" data-size="sm" type="button" data-act="edit" data-arg="${e.id}">${S.edit}</button><button class="nc-btn" data-size="sm" data-variant="danger" type="button" data-act="delete" data-arg="${e.id}">${S.del}</button></div></div>`;

  const addButton = () => html`<button class="nc-btn" type="button" data-act="add">${S.add}</button>`;

  const listHtml = () =>
    html`<p class="st-intro">${S.intro}</p><div class="sp-bar">${addButton()}</div>${
      list === undefined
        ? ""
        : list.length === 0
          ? html`<div class="nc-empty"><h3>${S.empty}</h3>${addButton()}</div>`
          : html`<div class="sp-list">${list.map(rowHtml)}</div>`
    }`;

  const formHtml = (f: Form) =>
    html`<div class="nc-pageform" data-state="form"><form id="de-form" novalidate aria-labelledby="de-title"><header class="nc-pageform-head"><button class="nc-btn" type="button" data-variant="quiet" data-act="cancel">${S.title}</button><h3 id="de-title">${f.id ? S.editTitle : S.addTitle}</h3></header>
<div class="nc-pageform-body nc-stack"><div class="nc-field"><label for="de-name">${S.name}</label><input class="nc-input" id="de-name" data-k="name" value="${f.name}" autocomplete="off" spellcheck="false"></div>
<div class="nc-env-box nc-cq"><table class="nc-env"><thead><tr><th scope="col">${S.colOn}</th><th scope="col">${S.colName}</th><th scope="col">${S.colValue}</th><th scope="col">${S.colSecret}</th><th scope="col"><span class="nc-sr">${S.colRemove}</span></th></tr></thead><tbody id="de-vars"></tbody></table></div>
<div class="sp-bar"><button class="nc-btn" data-size="sm" type="button" data-act="addvar">${S.addVariable}</button></div>
<div class="nc-field"><label for="de-hosts">${S.hosts}</label><textarea class="nc-input" id="de-hosts" data-k="hosts" rows="3" spellcheck="false" placeholder="${S.hostsPlaceholder}">${f.hosts}</textarea><span class="nc-field-hint">${S.hostsHint}</span></div>
<small class="sp-muted">${S.hint}</small><span class="sp-warn" id="de-nohost" role="status"></span></div>
<small class="nc-pageform-msg" id="de-err" role="alert"></small>
<footer class="nc-pageform-foot"><button class="nc-btn" type="button" data-act="test">${S.test}</button><span class="sp-grow"></span><button class="nc-btn" type="button" data-act="cancel">${S.cancel}</button><button class="nc-btn" data-variant="primary" type="submit">${S.save}</button></footer>
<span class="sp-muted" id="de-test" role="status"></span></form></div>`;

  function draw(): void {
    if (dead) return;
    root.innerHTML = String(form ? formHtml(form) : listHtml());
    const tbody = part("#de-vars");
    if (tbody && form) envTable(tbody, form.vars, { onChange: changed });
    sync();
  }

  function open(next: Form | null): void {
    form = next;
    orig = snapshot(next);
    testRun++;
    draw();
    part(next ? "#de-name" : '[data-act="add"]')?.focus();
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
    if (list?.some((e) => e.id !== f.id && e.name.toLowerCase() === name)) return S.duplicateName;
    if (!f.id && (list?.length ?? 0) >= MAX_ENVIRONMENTS) return S.tooMany;
    const names = filled(f.vars).map((v) => v.name.trim());
    if (names.some((n) => !n)) return S.variableName;
    if (new Set(names).size !== names.length) return S.duplicateVariable;
    return "";
  }

  /** A refused value is one line in the form; a failure of the server goes to the error bar. */
  function refused(e: unknown): void {
    if (e instanceof RpcError && e.kind === "invalid") {
      say("#de-err", e.code === "duplicateName" ? S.duplicateName : e.code === "tooManyRecords" ? S.tooMany : e.message);
    } else out.errorBar(ERR_KEY, messageOf(e));
  }

  async function save(): Promise<void> {
    const f = form;
    if (!f || busy) return;
    const reason = invalidReason(f);
    say("#de-err", reason);
    if (reason) return;
    const hosts = hostLines(f.hosts);
    busy = true;
    sync();
    try {
      await calls.save({
        ...(f.id ? { id: f.id } : {}),
        name: f.name.trim(),
        ...(f.id || hosts.length ? { hosts } : {}),
        vars: filled(f.vars).map(varInput),
      });
      busy = false;
      if (dead) return;
      out.errorBar(ERR_KEY, undefined);
      out.notice(S.savedNotice);
      if (form === f) open(null);
      void load();
    } catch (e) {
      busy = false;
      if (dead) return;
      sync();
      refused(e);
    }
  }

  async function test(): Promise<void> {
    const f = form;
    if (!f?.id || busy || dirty()) return;
    const run = ++testRun;
    say("#de-err", "");
    say("#de-test", "");
    busy = true;
    sync();
    try {
      const r = await calls.test(f.id);
      if (!dead && run === testRun) say("#de-test", r.message);
    } catch (e) {
      if (!dead && run === testRun) refused(e);
    } finally {
      busy = false;
      if (!dead) sync();
    }
  }

  async function remove(id: string): Promise<void> {
    const env = list?.find((x) => x.id === id);
    if (!env || busy) return;
    const r = await ask.confirm({ title: S.deleteTitle(env.name), message: S.deleteMessage, ok: S.del, danger: true });
    if (!r.ok || dead) return;
    busy = true;
    sync();
    try {
      await calls.remove(env.id);
      out.errorBar(ERR_KEY, undefined);
      out.notice(S.deletedNotice);
    } catch (e) {
      out.errorBar(ERR_KEY, messageOf(e));
      busy = false;
      sync();
      return;
    }
    busy = false;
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
        const e = list?.find((x) => x.id === id);
        if (e) open(formOf(e));
        break;
      }
      case "addvar":
        if (!form) break;
        form.vars.push(blankRow());
        draw();
        changed();
        part(`#de-vars tr[data-i="${form.vars.length - 1}"] [data-f="name"]`)?.focus();
        break;
      case "cancel":
        void leave();
        break;
      case "test":
        void test();
        break;
      case "delete":
        void remove(id);
        break;
    }
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    const k = t.dataset.k as "name" | "hosts" | undefined;
    if (!k || !form || form[k] === t.value) return;
    form[k] = t.value;
    changed();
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
  root.addEventListener("submit", onSubmit);
  root.addEventListener("keydown", onKey as EventListener);

  const offGuard = registerDraftGuard({ dirty, discard: () => open(null) });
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
