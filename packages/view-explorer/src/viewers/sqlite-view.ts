/** The SQLite viewer (explorer.md L218, L233): tables and views by name beside 200 read-only rows, paged by the server. */
import type { SqliteContent } from "@kedalion/contract/explorer";
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerSqliteStrings as S } from "@kedalion/strings";
import type { Viewer, ViewerHandle } from "./frame";

/** The server's page size. */
const PAGE = 200;
const BLOB = /^<blob \d+ bytes>$/;

export type SqliteLoad = (table?: string, offset?: number) => Promise<SqliteContent>;

/** `first` is the page already loaded; `load` fetches another table or page. */
export function mountSqlite(host: HTMLElement, first: SqliteContent, load: SqliteLoad): ViewerHandle {
  if (!first.tables.length) {
    render(host, html`<p class="ex-table-empty">${S.noTables}</p>`);
    return { destroy() {} };
  }
  let current = first;
  /** Only the reply of the last request is drawn. */
  let request = 0;
  let destroyed = false;

  render(
    host,
    html`<div class="nc-fv-sqlite"><ul class="nc-fv-tables" aria-label="${S.tables}">${first.tables.map(
      (t, i) => html`<li><button type="button" data-table="${i}">${t.name} <small>${t.view ? S.view : S.table}</small></button></li>`,
    )}</ul><div class="ex-sqlite-main"><div class="ex-strip"><span class="ex-table-sum" aria-live="polite"></span><span class="ex-grow"></span><button type="button" class="nc-btn" data-size="sm" data-page="-1">${S.previous}</button><button type="button" class="nc-btn" data-size="sm" data-page="1">${S.next}</button></div><div class="ex-banners"></div><div class="nc-fv-body" data-flush tabindex="0"></div></div></div>`,
  );
  const $ = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const body = $(".nc-fv-body");
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button[data-table]")];
  const [previous, next] = [...host.querySelectorAll<HTMLButtonElement>("button[data-page]")];

  function cellHtml(value: string | number | null): unknown {
    if (value === null) return html`<td data-null>NULL</td>`;
    const num = typeof value === "number";
    const blob = !num && BLOB.test(value);
    return html`<td title="${value}" ${num ? "data-num" : ""} ${blob ? "data-null" : ""}>${value}</td>`;
  }

  function draw(): void {
    const { tables, table, columns, rows, total, offset } = current;
    buttons.forEach((b, i) => b.setAttribute("aria-current", String(tables[i]!.name === table)));
    $(".ex-table-sum").textContent = S.rows(rows.length ? offset + 1 : 0, offset + rows.length, total);
    // Not `disabled`: the focus stays on the button at the first and last page.
    previous!.setAttribute("aria-disabled", String(offset === 0));
    next!.setAttribute("aria-disabled", String(offset + rows.length >= total));
    render(
      body,
      html`<table class="nc-fv-tbl"><thead><tr>${columns.map((c) => html`<th>${c}</th>`)}</tr></thead><tbody>${rows.map(
        (row) => html`<tr>${row.map(cellHtml)}</tr>`,
      )}</tbody></table>${rows.length ? "" : html`<p class="ex-table-empty">${S.noRows}</p>`}`,
    );
    body.scrollTop = 0;
  }

  async function go(table: string, offset: number): Promise<void> {
    const mine = ++request;
    body.setAttribute("aria-busy", "true");
    let error = "";
    try {
      const page = await load(table, offset);
      if (mine !== request || destroyed) return;
      current = page;
      draw();
    } catch (e) {
      if (mine !== request || destroyed) return;
      error = (e as Error).message;
    }
    body.removeAttribute("aria-busy");
    render($(".ex-banners"), error ? html`${bannerHtml({ key: "load", tone: "warn", title: "", text: error })}` : html``);
  }

  host.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    if (button.dataset.table !== undefined) void go(current.tables[Number(button.dataset.table)]!.name, 0);
    else if (button.dataset.page !== undefined) void go(current.table!, Math.max(0, current.offset + Number(button.dataset.page) * PAGE));
  });
  draw();

  return {
    focus: () => buttons[current.tables.findIndex((t) => t.name === current.table)]?.focus(),
    destroy: () => void (destroyed = true),
  };
}

export const sqliteViewer: Viewer = async (ctx) => {
  const { project: root, path } = ctx.ref;
  const load: SqliteLoad = (table, offset) => ctx.state.deps.call("files.sqlite", { root, path, table, offset });
  const first = await load();
  if (!ctx.signal.aborted) return mountSqlite(ctx.host, first, load);
};
