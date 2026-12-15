/** The table preview of a csv or tsv draft (explorer.md L225): filter, header sort, type hints, right-aligned numbers. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { type Association, effectiveName } from "../model/kinds";
import { type Cell, type ColumnType, nextSort, parseTable, ROW_LIMIT, type Sort, type TableData, viewRows } from "../model/table";
import { explorerTableStrings as S } from "@kedalion/strings";
import type { Viewer, ViewerHandle } from "./frame";

/** Typing pauses this long before the rows are filtered, so a large file keeps up with the keys. */
const FILTER_DELAY = 120;

export interface TableOptions {
  /** Extra attributes of a cell, for the HAR table's `data-method` and `data-status`. */
  cell?(column: number, value: Cell): { method?: string; status?: string } | undefined;
  /** Added after the row and column count. */
  extra?: string;
  /** A banner above the table, for a cut file. */
  notice?: string;
  status?(summary: string): void;
  /** Makes the rows selectable by click or Enter; `row` is the index in `data.rows`. */
  select?(row: number): void;
}
export interface TableHandle extends ViewerHandle {
  /** Unmarks the selected row and gives it the focus. */
  deselect(): void;
}

export function mountTable(host: HTMLElement, data: TableData, opts: TableOptions = {}): TableHandle {
  const { header, types, rows } = data;
  let filter = "";
  let sort: Sort | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const indexes = opts.select && new Map(rows.map((row, i) => [row, i]));
  let selected: number | undefined;

  const num = (column: number) => types[column] === "number";
  const hint = (type: ColumnType) => S.types[type];
  render(
    host,
    html`<div class="ex-strip"><div class="nc-input-wrap"><input class="nc-input" type="search" placeholder="${S.filter}" aria-label="${S.filter}"></div><span class="ex-table-sum" aria-live="polite"></span></div><div class="ex-banners"></div><div class="nc-fv-body" data-flush tabindex="0">${
      header.length
        ? html`<table class="nc-fv-tbl"><thead><tr>${header.map(
            (name, i) =>
              html`<th ${num(i) ? "data-num" : ""} aria-sort="none"><button type="button" class="nc-fv-sort" data-col="${i}">${name} <small>${hint(types[i]!)}</small></button></th>`,
          )}</tr></thead><tbody></tbody></table>`
        : html`<p class="ex-table-empty">${S.empty}</p>`
    }</div>`,
  );
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const input = $<HTMLInputElement>("input");
  const body = host.querySelector("tbody");
  const heads = [...host.querySelectorAll("th")];

  function cellHtml(value: Cell, column: number): unknown {
    if (value === null || value === "NULL") return html`<td data-null ${num(column) ? "data-num" : ""}>NULL</td>`;
    const extra = opts.cell?.(column, value);
    return html`<td title="${value}" ${num(column) ? "data-num" : ""} ${extra?.method ? html`data-method="${extra.method}"` : ""} ${extra?.status ? html`data-status="${extra.status}"` : ""}>${value}</td>`;
  }

  function rowHtml(row: Cell[]): unknown {
    if (!indexes) return html`<tr>${row.map(cellHtml)}</tr>`;
    const i = indexes.get(row)!;
    return html`<tr data-row="${i}" tabindex="-1" aria-selected="${String(i === selected)}">${row.map(cellHtml)}</tr>`;
  }

  const rowAt = (index: number | undefined) => (index === undefined ? null : body?.querySelector<HTMLElement>(`tr[data-row="${index}"]`));

  function choose(tr: HTMLElement): void {
    rowAt(selected)?.setAttribute("aria-selected", "false");
    selected = Number(tr.dataset.row);
    tr.setAttribute("aria-selected", "true");
    rove(tr);
    opts.select!(selected);
  }

  function rove(tr: HTMLElement): void {
    body!.querySelector('tr[tabindex="0"]')?.setAttribute("tabindex", "-1");
    tr.setAttribute("tabindex", "0");
    tr.focus();
  }

  if (opts.select && body) {
    body.addEventListener("click", (e) => {
      const tr = (e.target as Element).closest<HTMLElement>("tr");
      if (tr) choose(tr);
    });
    body.addEventListener("keydown", (e) => {
      const tr = (e.target as Element).closest<HTMLElement>("tr");
      if (!tr) return;
      const next = e.key === "ArrowDown" ? tr.nextElementSibling : e.key === "ArrowUp" ? tr.previousElementSibling : null;
      if (e.key === "Enter" || e.key === " ") choose(tr);
      else if (next) rove(next as HTMLElement);
      else return;
      e.preventDefault();
    });
  }

  function draw(): void {
    const found = viewRows(rows, (row) => row, filter, sort);
    const summary = `${S.summary(found.length, rows.length, header.length)}${opts.extra ? ` · ${opts.extra}` : ""}`;
    $(".ex-table-sum").textContent = summary;
    opts.status?.(summary);
    const banners = [
      opts.notice && bannerHtml({ key: "cut", tone: "warn", title: "", text: opts.notice }),
      found.length > ROW_LIMIT && bannerHtml({ key: "capped", tone: "info", title: "", text: S.capped(ROW_LIMIT, found.length) }),
    ].filter(Boolean);
    render($(".ex-banners"), html`${banners}`);
    if (body) render(body, html`${found.slice(0, ROW_LIMIT).map(rowHtml)}`);
    // One row takes Tab: the selected one, else the first.
    if (indexes) (rowAt(selected) ?? body?.querySelector("tr"))?.setAttribute("tabindex", "0");
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      filter = input.value;
      draw();
    }, FILTER_DELAY);
  });
  // The header is drawn once, so the focus stays on its button.
  host.querySelector("thead")?.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("button[data-col]");
    if (!button) return;
    sort = nextSort(sort, Number(button.dataset.col));
    heads.forEach((th, i) => th.setAttribute("aria-sort", sort?.column !== i ? "none" : sort.desc ? "descending" : "ascending"));
    draw();
  });
  draw();

  return {
    focus: () => input.focus(),
    deselect() {
      const tr = rowAt(selected);
      selected = undefined;
      tr?.setAttribute("aria-selected", "false");
      if (tr) rove(tr);
      else input.focus();
    },
    destroy: () => clearTimeout(timer),
  };
}

export const tableViewer: Viewer = async (ctx) => {
  const name = effectiveName(ctx.name, ctx.state.deps.setting<Association[] | undefined>("explorer.fileAssociations"));
  const data = parseTable(name, ctx.text ?? "");
  if ("error" in data) throw new Error(data.error);
  const truncated = ctx.state.buffers.of(ctx.tabId)?.meta?.get()?.truncated;
  return mountTable(ctx.host, data, { notice: truncated ? S.truncated : undefined });
};
