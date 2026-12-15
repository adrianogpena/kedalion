import { html, raw } from "@kedalion/nocturne/escaping.js";
import { openMenuAt } from "@kedalion/nocturne/popover-menu.js";
import { route } from "../core/router";
import { rpc, type RouteShape } from "../core/rpc";
import { ask as realAsk, notify as realNotify, type Ask, type Notify } from "../core/services";
import { icon } from "../settings/render";
import { uiSettingsDataStrings as settingsDataStrings } from "@kedalion/strings";
import { connectionCalls } from "./connections";
import { messageOf } from "./info";

const S = settingsDataStrings.logs;
const ERR_KEY = "settings.data.logs";

export type LogKind = "sql" | "http";
export type LogSource = "ui" | "mcp";

export type LogRow = {
  id: number;
  at: number;
  write: boolean;
  ms: number;
  error: string | null;
  session?: string;
  connectionId?: string;
  sql?: string;
  rows?: number | null;
  method?: string;
  url?: string;
  status?: number;
  environment?: string;
};

export type LogFilter = { text?: string; connectionId?: string; environment?: string };

export type LogCalls = {
  list(kind: LogKind, source: LogSource): Promise<LogRow[]>;
  filter(kind: LogKind, source: LogSource, f: LogFilter): Promise<LogRow[]>;
  remove(kind: LogKind, id: number): Promise<unknown>;
  clear(kind: LogKind, source: LogSource): Promise<unknown>;
  connections(): Promise<{ id: string; name: string }[]>;
};

export type LogDeps = {
  calls?: LogCalls;
  notify?: Pick<Notify, "notice" | "errorBar">;
  ask?: Pick<Ask, "confirm">;
  copy?: (text: string) => Promise<unknown>;
};

const post = async <T>(id: string, input: Record<string, unknown>): Promise<T> =>
  (await rpc<RouteShape>(id, input as never)) as T;

export const logCalls: LogCalls = {
  list: async (kind, source) => (await post<{ rows: LogRow[] }>("data.log.list", { kind, source })).rows,
  filter: async (kind, source, f) => (await post<{ rows: LogRow[] }>("data.log.filter", { kind, source, ...f })).rows,
  remove: (kind, id) => post("data.log.delete", { kind, ids: [id] }),
  clear: (kind, source) => post("data.log.clear", { kind, source }),
  connections: () => connectionCalls.list(),
};

const pad = (n: number): string => String(n).padStart(2, "0");
const timeText = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** Settings > Data > Logs: the SQL and HTTP calls of the user and of Claude. Returns the cleanup. */
export function mountLogs(host: HTMLElement, deps: LogDeps = {}): () => void {
  const calls = deps.calls ?? logCalls;
  const out = deps.notify ?? realNotify;
  const ask = deps.ask ?? realAsk;
  const copy = deps.copy ?? ((text: string) => navigator.clipboard.writeText(text));

  let kind: LogKind = "sql";
  let source: LogSource = "ui";
  let text = "";
  let picked = "";
  let all: LogRow[] | undefined;
  let rows: LogRow[] = [];
  let names = new Map<string, string>();
  let run = 0;
  let dead = false;
  let menu: HTMLElement | undefined;
  const open = new Set<number>();

  const root = document.createElement("div");
  const seg = (name: string, label: string, choices: [string, string][], value: string) =>
    html`<fieldset class="nc-seg" role="radiogroup" aria-label="${label}">${choices.map(
      ([v, l]) => html`<label><input type="radio" name="${name}" data-lg="${name}" value="${v}" ${v === value ? raw("checked") : ""}>${l}</label>`,
    )}</fieldset>`;
  root.innerHTML = String(html`<p class="st-intro">${S.intro}</p><div class="sp-bar">${seg("lg-kind", S.kind, [["sql", S.sql], ["http", S.http]], kind)}${seg("lg-who", S.who, [["ui", S.you], ["mcp", S.claude]], source)}
<input class="nc-input sp-grow" type="search" data-lg="lg-text" placeholder="${S.filter}" aria-label="${S.filterLabel}" autocomplete="off" spellcheck="false">
<select class="nc-input" data-lg="lg-pick"></select>
<button class="nc-btn" data-size="sm" data-variant="danger" type="button" data-act="lg-clear" disabled>${S.clear}</button></div><div data-lg="lg-body"></div>`);
  host.append(root);
  const part = <T extends HTMLElement>(name: string): T => root.querySelector<T>(`[data-lg="${name}"], [data-act="${name}"]`) as T;

  const connectionName = (id: string | undefined): string => names.get(id ?? "") ?? S.deleted;

  function drawPick(): void {
    const values = new Map<string, string>();
    for (const r of all ?? []) {
      const key = kind === "sql" ? r.connectionId : r.environment;
      if (key) values.set(key, kind === "sql" ? connectionName(key) : key);
    }
    if (picked && !values.has(picked)) picked = "";
    const label = kind === "sql" ? S.allConnections : S.allEnvironments;
    const select = part<HTMLSelectElement>("lg-pick");
    select.setAttribute("aria-label", label);
    select.innerHTML = String(html`<option value="">${label}</option>${[...values].map(([v, l]) => html`<option value="${v}">${l}</option>`)}`);
    select.value = picked;
  }

  const result = (r: LogRow) => {
    if (r.error) return html`<span class="nc-badge nc-tone-crit">${S.failed}</span> ${r.error}`;
    if (kind === "sql") return html`<span class="nc-badge nc-tone-ok">${S.ok}</span> ${r.rows === null || r.rows === undefined ? "" : `${S.rows(r.rows)} · `}${r.ms} ms`;
    const tone = (r.status ?? 0) >= 400 ? "nc-tone-crit" : "nc-tone-ok";
    return html`<span class="nc-badge ${tone}">${r.status ?? ""}</span> ${r.ms} ms${r.environment ? ` · ${r.environment}` : ""}`;
  };

  const rowHtml = (r: LogRow) => {
    const sql = kind === "sql";
    const shown = sql && open.has(r.id);
    const time = timeText(r.at);
    const head = sql
      ? html`<button type="button" class="nc-xrow-btn" aria-expanded="${String(shown)}" data-act="lg-toggle" data-arg="${r.id}">${icon("chevron-right")}${time}</button>`
      : html`${time}`;
    const who = sql ? html`${connectionName(r.connectionId)}` : html`<b>${r.method ?? ""}</b>`;
    return html`<tr data-row="${r.id}" ${shown ? raw("data-open") : ""}><td>${head}</td><td>${who}${r.write ? html` <span class="nc-badge nc-tone-warn">${S.write}</span>` : ""}${r.session ? html` <span class="nc-badge" data-variant="quiet">${r.session}</span>` : ""}</td><td class="sp-mono">${sql ? (r.sql ?? "").split("\n")[0] : r.url}</td><td>${result(r)}</td><td><button class="nc-btn" type="button" data-variant="quiet" data-size="sm" data-act="lg-menu" data-arg="${r.id}" aria-label="${S.actionsFor(time)}">⋯</button></td></tr>${
      shown ? html`<tr class="nc-xrow-detail"><td colspan="5"><pre class="sp-mono">${r.sql}</pre></td></tr>` : ""
    }`;
  };

  function draw(): void {
    if (dead || all === undefined) return;
    drawPick();
    part<HTMLButtonElement>("lg-clear").disabled = all.length === 0;
    part("lg-body").innerHTML = String(
      rows.length === 0
        ? html`<p class="sp-faint">${all.length === 0 ? S.empty : S.noMatch}</p>`
        : html`<div class="sp-loglist"><table class="nc-table"><thead><tr><th scope="col">${S.time}</th><th scope="col">${S.source}</th><th scope="col">${kind === "sql" ? S.firstLine : S.url}</th><th scope="col">${S.result}</th><th scope="col"><span class="nc-sr">${S.actions}</span></th></tr></thead><tbody>${rows.map(rowHtml)}</tbody></table></div>`,
    );
  }

  const filterNow = (): LogFilter => ({
    ...(text.trim() ? { text: text.trim() } : {}),
    ...(picked ? (kind === "sql" ? { connectionId: picked } : { environment: picked }) : {}),
  });

  async function load(): Promise<void> {
    const mine = ++run;
    const [k, s] = [kind, source];
    try {
      const f = filterNow();
      const [list, hits, conns] = await Promise.all([
        calls.list(k, s),
        Object.keys(f).length > 0 ? calls.filter(k, s, f) : undefined,
        calls.connections().catch(() => []),
      ]);
      if (dead || mine !== run) return;
      names = new Map(conns.map((c) => [c.id, c.name]));
      all = list;
      rows = hits ?? list;
      out.errorBar(ERR_KEY, undefined);
      draw();
    } catch (e) {
      if (!dead && mine === run) out.errorBar(ERR_KEY, S.loadFailed(messageOf(e)));
    }
  }

  const reset = (): void => {
    picked = "";
    open.clear();
    all = undefined;
    rows = [];
    part("lg-body").innerHTML = "";
    part<HTMLButtonElement>("lg-clear").disabled = true;
    void load();
  };

  async function change(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      out.errorBar(ERR_KEY, messageOf(e));
      return;
    }
    if (!dead) await load();
  }

  async function clear(): Promise<void> {
    const [k, s] = [kind, source];
    const r = await ask.confirm({ title: S.clearTitle(k === "sql" ? S.sql : S.http, s === "ui" ? S.you : S.claude), message: S.clearMessage, ok: S.clear, danger: true });
    if (!r.ok || dead) return;
    await change(() => calls.clear(k, s));
  }

  const closeMenu = (): void => {
    menu?.remove();
    menu = undefined;
  };

  function openMenu(row: LogRow, opener: HTMLElement): void {
    closeMenu();
    const k = kind;
    const el = document.createElement("div");
    el.className = "nc-menu";
    el.setAttribute("role", "menu");
    el.setAttribute("popover", "auto");
    const entries: [string, () => void][] = [
      [
        k === "sql" ? S.copySql : S.copyUrl,
        () =>
          void copy((k === "sql" ? row.sql : row.url) ?? "").then(
            () => out.notice(S.copied),
            (e) => out.errorBar(ERR_KEY, messageOf(e)),
          ),
      ],
      [S.del, () => void change(() => calls.remove(k, row.id))],
    ];
    for (const [label, pick] of entries) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "nc-menu-item";
      b.setAttribute("role", "menuitem");
      b.textContent = label;
      b.addEventListener("click", () => {
        closeMenu();
        pick();
      });
      el.append(b);
    }
    (root.closest("dialog, [popover]") ?? document.body).append(el);
    menu = el;
    const at = opener.getBoundingClientRect();
    if (typeof el.showPopover === "function") openMenuAt(el, at.left, at.bottom, opener);
    el.querySelector<HTMLElement>(".nc-menu-item")?.focus();
  }

  const onClick = (ev: Event): void => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
    if (!b || b.disabled) return;
    const row = rows.find((r) => r.id === Number(b.dataset.arg));
    if (b.dataset.act === "lg-clear") void clear();
    else if (b.dataset.act === "lg-menu" && row) openMenu(row, b);
    else if (b.dataset.act === "lg-toggle" && row) {
      if (!open.delete(row.id)) open.add(row.id);
      draw();
      root.querySelector<HTMLElement>(`[data-act="lg-toggle"][data-arg="${row.id}"]`)?.focus();
    }
  };

  const onChange = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.lg === "lg-kind") {
      kind = t.value as LogKind;
      reset();
    } else if (t.dataset.lg === "lg-who") {
      source = t.value as LogSource;
      reset();
    } else if (t.dataset.lg === "lg-pick") {
      picked = t.value;
      void load();
    }
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.lg !== "lg-text" || t.value === text) return;
    text = t.value;
    void load();
  };

  const onKey = (ev: KeyboardEvent): void => {
    const t = ev.target as HTMLInputElement;
    if (ev.key !== "Escape" || t.dataset.lg !== "lg-text" || !t.value) return;
    ev.preventDefault();
    t.value = text = "";
    void load();
  };

  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  root.addEventListener("keydown", onKey as EventListener);

  let shown = route.get().view === "settings";
  const offRoute = route.subscribe((r) => {
    const now = r.view === "settings";
    if (now && !shown) void load();
    shown = now;
  });
  void load();

  return () => {
    dead = true;
    offRoute();
    closeMenu();
    out.errorBar(ERR_KEY, undefined);
    root.remove();
  };
}
