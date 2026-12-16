import { html, raw } from "@kedalion/nocturne/escaping.js";
import type { ConnectionType, PublicConnection } from "@kedalion/contract/dashboard";
import { ask, notify } from "../../../ui/src/core/services";
import { api } from "../api";
import { dashboardSettingsStrings as S } from "@kedalion/strings";

export const MAX_CONNECTIONS = 50;
export const DEFAULT_URL: Record<ConnectionType, string> = {
  github: "https://api.github.com",
  todoist: "https://api.todoist.com/api/v1",
  jira: "",
};
const TYPES: ConnectionType[] = ["github", "jira", "todoist"];

export type ConnectionForm = {
  id: string;
  type: ConnectionType;
  name: string;
  baseUrl: string;
  user: string;
  token: string;
  clearToken: boolean;
  hasToken: boolean;
};

export function emptyForm(): ConnectionForm {
  return { id: "", type: "github", name: "", baseUrl: DEFAULT_URL.github, user: "", token: "", clearToken: false, hasToken: false };
}

export function formOf(c: PublicConnection): ConnectionForm {
  return { id: c.id, type: c.type, name: c.name, baseUrl: c.baseUrl, user: c.user ?? "", token: "", clearToken: false, hasToken: c.hasToken };
}

/** First validation error of the form, or "". */
export function validateConnection(f: ConnectionForm, count: number): string {
  if (!f.name.trim()) return S.enterName;
  if (!/^https?:\/\/[^\s/]+/i.test(f.baseUrl.trim())) return S.invalidUrl;
  if (!f.id && count >= MAX_CONNECTIONS) return S.tooMany;
  return "";
}

export const cleanUrl = (u: string): string => u.trim().replace(/\/+$/, "");

/** The save input: the token only when typed, `type` only when new. */
export function saveInput(f: ConnectionForm): Parameters<typeof api.connections.save>[0] {
  return {
    ...(f.id ? { id: f.id } : { type: f.type }),
    name: f.name.trim(),
    baseUrl: cleanUrl(f.baseUrl),
    user: f.type === "jira" ? f.user.trim() : "",
    ...(f.token ? { token: f.token } : {}),
    ...(f.clearToken && !f.token ? { clearToken: true } : {}),
  };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const badge = (c: PublicConnection): string =>
  c.hasToken
    ? `<span class="nc-badge" data-variant="quiet">${S.badgeToken}</span>`
    : c.type === "github"
      ? `<span class="nc-badge" data-variant="quiet">${S.badgeGh}</span>`
      : `<span class="nc-badge nc-tone-warn">${S.badgeNoToken}</span>`;

const field = (label: string, ctl: unknown, hint = "", id = ""): unknown =>
  html`<div class="nc-field"><label ${id ? raw(`for="${id}"`) : ""}>${label}</label>${ctl}${hint ? html`<span class="nc-field-hint">${hint}</span>` : ""}</div>`;

/** The Connections section: list, form, test, delete. Returns the cleanup. */
export function mountConnections(host: HTMLElement): () => void {
  let list: PublicConnection[] = [];
  let form: ConnectionForm | null = null;
  let error = "";
  let testText = "";
  let busy = false;
  let dead = false;
  const results = new Map<string, boolean>();

  const listHtml = (): unknown =>
    list.length === 0
      ? html`<div class="nc-empty"><h3>${S.noConnections}</h3><p>${S.noConnectionsHint}</p></div>`
      : html`<div class="ds-conn-list">${list.map(
          (c) =>
            html`<div class="ds-conn-line" data-id="${c.id}"><div><b>${c.name}</b> <span class="nc-badge" data-variant="quiet">${S.types[c.type]}</span> ${raw(results.get(c.id) === false ? `<span class="nc-badge nc-tone-warn">${S.badgeTestFailed}</span>` : badge(c))}<span class="ds-faint ds-mono">${c.baseUrl}${c.user ? ` · ${c.user}` : ""}</span><span class="ds-faint" data-test-result="${c.id}"></span></div><div class="ds-act"><button class="nc-btn" data-size="sm" type="button" data-act="test" data-arg="${c.id}">${S.test}</button><button class="nc-btn" data-size="sm" type="button" data-act="edit" data-arg="${c.id}">${S.edit}</button><button class="nc-btn" data-size="sm" data-variant="danger" type="button" data-act="delete" data-arg="${c.id}">${S.del}</button></div></div>`,
        )}</div>`;

  const formHtml = (f: ConnectionForm): unknown => {
    const edit = !!f.id;
    const stored = edit && f.hasToken && !f.clearToken;
    const typeSel = html`<span class="nc-input-wrap" data-end><select class="nc-input" id="ds-f-type" data-f="type" ${edit ? raw("disabled") : ""}>${TYPES.map((t) => html`<option value="${t}" ${t === f.type ? raw("selected") : ""}>${S.types[t]}</option>`)}</select><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span>`;
    const input = (k: string, v: string, o = ""): unknown =>
      html`<input class="nc-input" id="ds-f-${k}" data-f="${k}" value="${v}" autocomplete="off" spellcheck="false" ${raw(o)}>`;
    const ph = f.type === "jira" ? "https://example.atlassian.net" : DEFAULT_URL[f.type];
    const tokenPh = stored ? S.tokenSaved : f.type === "github" ? S.tokenOptionalGh : "";
    return html`<div class="nc-pageform" data-state="form"><form data-view="form" id="ds-form" novalidate><header class="nc-pageform-head"><button class="nc-btn" type="button" data-variant="quiet" data-act="cancel">${S.back}</button><h2>${edit ? S.editTitle : S.addTitle}</h2></header>
<div class="nc-pageform-body nc-stack"><div class="ds-two">${field(S.fieldType, typeSel, edit ? S.typeFixed : "", "ds-f-type")}${field(S.fieldName, input("name", f.name, 'maxlength="200"'), "", "ds-f-name")}</div>
${field(S.fieldBaseUrl, input("baseUrl", f.baseUrl, `placeholder="${ph}"`), f.type === "github" ? S.hintGithubUrl : "", "ds-f-baseUrl")}
${f.type === "jira" ? field(S.fieldUser, input("user", f.user, 'maxlength="200"'), S.hintUser, "ds-f-user") : ""}
${field(S.fieldToken, html`<span class="ds-secret"><input class="nc-input" id="ds-f-token" data-f="token" type="password" autocomplete="off" placeholder="${tokenPh}" value="">${stored ? html`<button class="nc-btn" type="button" data-act="rmtoken">${S.removeToken}</button>` : ""}</span>`, S.hintToken, "ds-f-token")}
<span id="ds-test" class="ds-muted" role="status">${testText}</span></div><small class="nc-pageform-msg" id="ds-err" role="alert">${error}</small>
<footer class="nc-pageform-foot"><button class="nc-btn" type="button" data-act="form-test" ${busy ? raw("disabled") : ""}>${S.test}</button><span style="flex:1"></span><button class="nc-btn" type="button" data-act="cancel">${S.cancel}</button><button class="nc-btn" data-variant="primary" type="submit" ${busy ? raw("disabled") : ""}>${S.save}</button></footer></form></div>`;
  };

  const draw = (): void => {
    if (dead) return;
    host.innerHTML = String(
      form
        ? html`<div class="ds-connections">${formHtml(form)}</div>`
        : html`<div class="ds-connections"><p class="st-intro">${S.connectionsIntro}</p><div class="ds-bar"><button class="nc-btn" type="button" data-act="add">${S.add}</button></div>${listHtml()}</div>`,
    );
  };

  const reload = async (): Promise<void> => {
    try {
      list = await api.connections.list();
      notify.errorBar(S.errKey, undefined);
    } catch (e) {
      notify.errorBar(S.errKey, S.loadFailed(messageOf(e)));
    }
    draw();
  };

  const open = (f: ConnectionForm | null): void => {
    form = f;
    error = "";
    testText = "";
    draw();
  };

  /** Validates and stores the form; returns the saved connection or undefined (error shown). */
  const persist = async (): Promise<PublicConnection | undefined> => {
    if (!form) return undefined;
    const bad = validateConnection(form, list.length);
    if (bad) {
      error = bad;
      draw();
      return undefined;
    }
    error = "";
    busy = true;
    try {
      const saved = await api.connections.save(saveInput(form));
      const i = list.findIndex((c) => c.id === saved.id);
      if (i < 0) list.push(saved);
      else list[i] = saved;
      return saved;
    } catch (e) {
      error = messageOf(e);
      return undefined;
    } finally {
      busy = false;
    }
  };

  const runTest = async (id: string): Promise<string> => {
    try {
      const r = await api.connections.test(id);
      results.set(id, r.ok);
      return r.ok ? (r.user ? S.connectedAs(r.user) : S.connected) : S.testFailed(r.error.message);
    } catch (e) {
      results.set(id, false);
      return messageOf(e);
    }
  };

  const onSubmit = async (ev: Event): Promise<void> => {
    ev.preventDefault();
    const saved = await persist();
    if (!saved) {
      draw();
      return;
    }
    form = null;
    draw();
    notify.notice(S.saved);
  };

  const act = async (name: string, arg: string): Promise<void> => {
    if (name === "add") open(emptyForm());
    else if (name === "edit") {
      const c = list.find((x) => x.id === arg);
      if (c) open(formOf(c));
    } else if (name === "cancel") open(null);
    else if (name === "rmtoken" && form) {
      form.clearToken = true;
      form.token = "";
      draw();
    } else if (name === "delete") {
      const c = list.find((x) => x.id === arg);
      if (!c) return;
      const r = await ask.confirm({ title: S.deleteTitle(c.name), message: S.deleteMessage, ok: S.del, danger: true });
      if (!r.ok) return;
      try {
        await api.connections.delete(c.id);
        list = list.filter((x) => x.id !== c.id);
        results.delete(c.id);
        draw();
        notify.notice(S.deleted);
      } catch (e) {
        notify.errorBar(S.errKey, messageOf(e));
      }
    } else if (name === "test") {
      const out = host.querySelector(`[data-test-result="${arg}"]`);
      if (out) out.textContent = S.testing;
      const text = await runTest(arg);
      draw();
      const again = host.querySelector(`[data-test-result="${arg}"]`);
      if (again) again.textContent = text;
    } else if (name === "form-test" && form) {
      const saved = await persist();
      if (!saved) {
        draw();
        return;
      }
      form = formOf(saved);
      testText = S.testing;
      draw();
      testText = await runTest(saved.id);
      draw();
    }
  };

  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (b) void act(b.dataset.act ?? "", b.dataset.arg ?? "");
  };
  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement | HTMLSelectElement;
    const k = t.dataset.f;
    if (!k || !form) return;
    if (k === "type") {
      form.type = t.value as ConnectionType;
      form.baseUrl = DEFAULT_URL[form.type];
      draw();
    } else if (k === "name" || k === "baseUrl" || k === "user" || k === "token") form[k] = t.value;
  };
  const onSubmitEvt = (ev: Event): void => void onSubmit(ev);

  host.addEventListener("click", onClick);
  host.addEventListener("input", onInput);
  host.addEventListener("change", onInput);
  host.addEventListener("submit", onSubmitEvt);
  draw();
  void reload();
  return () => {
    dead = true;
    host.removeEventListener("click", onClick);
    host.removeEventListener("input", onInput);
    host.removeEventListener("change", onInput);
    host.removeEventListener("submit", onSubmitEvt);
    notify.errorBar(S.errKey, undefined);
    host.innerHTML = "";
  };
}
