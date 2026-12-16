import { html, raw } from "@kedalion/nocturne/escaping.js";
import { registerDraftGuard } from "../core/registry";
import { route } from "../core/router";
import { rpc, RpcError, type RouteShape } from "../core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../core/services";
import { uiSettingsDataStrings as D } from "@kedalion/strings";
import { messageOf } from "./info";

const S = D.defaults;
const ERR_KEY = "settings.data.defaults";

export type ProjectDefault = {
  projectId: string;
  name: string;
  path: string;
  connection: string | null;
  environment: string | null;
  kubeContext: string | null;
  kubeNamespace: string | null;
};

export type Named = { id: string; name: string };

export type DefaultCalls = {
  list(): Promise<ProjectDefault[]>;
  connections(): Promise<Named[]>;
  environments(): Promise<Named[]>;
  contexts(): Promise<string[]>;
  save(input: Record<string, unknown>): Promise<unknown>;
};

export type DefaultDeps = {
  calls?: DefaultCalls;
  notify?: Pick<Notify, "notice" | "errorBar">;
  ask?: Pick<Ask, "confirm">;
};

const post = async <T>(id: string, input: Record<string, unknown>): Promise<T> =>
  (await rpc<RouteShape>(id, input as never)) as T;

export const defaultCalls: DefaultCalls = {
  list: async () => (await post<{ defaults: ProjectDefault[] }>("data.defaults.list", {})).defaults,
  connections: async () => (await post<{ connections: Named[] }>("data.connections.list", {})).connections,
  environments: async () => (await post<{ environments: Named[] }>("data.environments.list", {})).environments,
  contexts: async () => (await post<{ contexts: string[] }>("data.defaults.contexts", {})).contexts,
  save: (input) => post("data.defaults.save", input),
};

type Form = { projectId: string; connection: string; environment: string; kubeContext: string; kubeNamespace: string };

/** Settings > Data > Project defaults: one row per project, one form. Returns the cleanup. */
export function mountProjectDefaults(host: HTMLElement, deps: DefaultDeps = {}): () => void {
  const calls = deps.calls ?? defaultCalls;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;

  let list: ProjectDefault[] | undefined;
  let connections: Named[] = [];
  let environments: Named[] = [];
  let contexts: string[] = [];
  let form: Form | null = null;
  let orig = "";
  let busy = false;
  let dead = false;

  const root = document.createElement("div");
  host.append(root);

  const dirty = (): boolean => !!form && JSON.stringify(form) !== orig;
  const say = (sel: string, text: string): void => {
    const el = root.querySelector(sel);
    if (el) el.textContent = text;
  };

  /** A saved id that no longer exists reads as "None". */
  const known = (all: Named[], id: string | null): Named | undefined => all.find((x) => x.id === id);

  const rowHtml = (p: ProjectDefault) => {
    const chips = [
      known(connections, p.connection)?.name,
      known(environments, p.environment)?.name,
      p.kubeContext ? (p.kubeNamespace ? `${p.kubeContext} / ${p.kubeNamespace}` : p.kubeContext) : undefined,
    ].filter((c): c is string => !!c);
    return html`<div class="sp-line" data-id="${p.projectId}"><div><span><b>${p.name}</b>${chips.map((c) => html` <span class="nc-badge" data-variant="quiet">${c}</span>`)}</span><span class="sp-mono sp-faint">${p.path}</span></div><div class="sp-actions"><button class="nc-btn" data-size="sm" type="button" data-act="edit" data-arg="${p.projectId}">${S.edit}</button></div></div>`;
  };

  const listHtml = () =>
    html`<p class="st-intro">${S.intro}</p>${
      list === undefined
        ? ""
        : list.length === 0
          ? html`<div class="nc-empty"><h3>${S.empty}</h3><p>${S.emptyHint}</p></div>`
          : html`<div class="sp-list">${list.map(rowHtml)}</div>`
    }`;

  const select = (key: "connection" | "environment", label: string, all: Named[], value: string) =>
    html`<div class="nc-field"><label for="dd-${key}">${label}</label><span class="nc-input-wrap" data-end><select class="nc-input" id="dd-${key}" data-k="${key}"><option value="">${S.none}</option>${all.map((x) => html`<option value="${x.id}" ${x.id === value ? raw("selected") : ""}>${x.name}</option>`)}</select><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span></div>`;

  const text = (key: "kubeContext" | "kubeNamespace", label: string, value: string, attrs = "") =>
    html`<div class="nc-field"><label for="dd-${key}">${label}</label><input class="nc-input" id="dd-${key}" data-k="${key}" value="${value}" autocomplete="off" spellcheck="false" ${raw(attrs)}></div>`;

  const combo = (key: "kubeContext", label: string, value: string, listId: string, options: string[]) =>
    html`<div class="nc-field"><label for="dd-${key}">${label}</label><span class="nc-input-wrap" data-end><input class="nc-input sp-combo" id="dd-${key}" data-k="${key}" value="${value}" autocomplete="off" spellcheck="false" list="${listId}"><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span><datalist id="${listId}">${options.map((c) => html`<option value="${c}"></option>`)}</datalist></div>`;

  const formHtml = (f: Form) =>
    html`<div class="nc-pageform" data-state="form"><form id="dd-form" novalidate aria-labelledby="dd-title"><header class="nc-pageform-head"><button class="nc-btn" type="button" data-variant="quiet" data-act="cancel">${S.title}</button><h3 id="dd-title">${list?.find((p) => p.projectId === f.projectId)?.name ?? ""}</h3></header>
<div class="nc-pageform-body nc-stack">${select("connection", S.connection, connections, f.connection)}${select("environment", S.environment, environments, f.environment)}
${combo("kubeContext", S.kubeContext, f.kubeContext, "dd-contexts", contexts)}
${text("kubeNamespace", S.kubeNamespace, f.kubeNamespace)}<small class="sp-muted">${S.hint}</small></div>
<small class="nc-pageform-msg" id="dd-err" role="alert"></small>
<footer class="nc-pageform-foot"><span class="sp-grow"></span><button class="nc-btn" type="button" data-act="cancel">${S.cancel}</button><button class="nc-btn" data-variant="primary" type="submit">${S.save}</button></footer></form></div>`;

  function draw(): void {
    if (dead) return;
    root.innerHTML = String(form ? formHtml(form) : listHtml());
  }

  function open(next: Form | null): void {
    const from = form?.projectId;
    form = next;
    orig = JSON.stringify(next);
    draw();
    if (next) root.querySelector<HTMLElement>("#dd-connection")?.focus();
    else if (from) [...root.querySelectorAll<HTMLElement>('[data-act="edit"]')].find((b) => b.dataset.arg === from)?.focus();
  }

  async function load(): Promise<void> {
    try {
      const [p, c, e] = await Promise.all([calls.list(), calls.connections(), calls.environments()]);
      if (dead) return;
      list = p;
      connections = c;
      environments = e;
      out.errorBar(ERR_KEY, undefined);
    } catch (e) {
      if (dead) return;
      out.errorBar(ERR_KEY, S.loadFailed(messageOf(e)));
    }
    if (!form) draw();
  }

  /** Suggestions only: kubectl may be slow or missing, so the form never waits for it. */
  async function loadContexts(): Promise<void> {
    try {
      contexts = await calls.contexts();
    } catch {
      return;
    }
    const options = root.querySelector("#dd-contexts");
    if (!dead && options) options.innerHTML = String(html`${contexts.map((c) => html`<option value="${c}"></option>`)}`);
  }

  async function leave(): Promise<void> {
    if (dirty()) {
      const r = await ask.confirm({ title: D.discardTitle, message: D.discardMessage, ok: D.discard, danger: true });
      if (!r.ok || dead) return;
    }
    open(null);
    void load();
  }

  async function save(): Promise<void> {
    const f = form;
    if (!f || busy) return;
    const context = f.kubeContext.trim();
    const namespace = f.kubeNamespace.trim();
    const reason = namespace && !context ? S.namespaceNeedsContext : "";
    say("#dd-err", reason);
    if (reason) return;
    busy = true;
    const submit = root.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      await calls.save({
        projectId: f.projectId,
        connection: f.connection || null,
        environment: f.environment || null,
        kubeContext: context || null,
        kubeNamespace: namespace || null,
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
      if (submit) submit.disabled = false;
      if (e instanceof RpcError && e.kind === "invalid") say("#dd-err", e.message);
      else out.errorBar(ERR_KEY, messageOf(e));
    }
  }

  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    if (b.dataset.act === "cancel") void leave();
    if (b.dataset.act !== "edit") return;
    const p = list?.find((x) => x.projectId === b.dataset.arg);
    if (!p) return;
    open({
      projectId: p.projectId,
      connection: known(connections, p.connection)?.id ?? "",
      environment: known(environments, p.environment)?.id ?? "",
      kubeContext: p.kubeContext ?? "",
      kubeNamespace: p.kubeNamespace ?? "",
    });
    void loadContexts();
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    const k = t.dataset.k as keyof Form | undefined;
    if (k && form) form[k] = t.value;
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
