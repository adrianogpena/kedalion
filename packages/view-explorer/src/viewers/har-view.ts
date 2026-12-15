/** A HAR capture (explorer.md L227): the request table of `mountTable`, with a detail pane for the chosen request. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { type HarRow, parseHar } from "../model/har";
import { splitBox } from "../sidebar/split";
import { explorerHarStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";
import { mountTable } from "./table-view";

/** A longer body is cut, so one large response does not stall the pane. */
export const BODY_LIMIT = 100_000;

type Pair = { name?: unknown; value?: unknown };
interface Entry {
  startedDateTime?: unknown;
  request?: { headers?: Pair[]; queryString?: Pair[]; postData?: { text?: unknown; params?: Pair[] } };
  response?: { statusText?: unknown; headers?: Pair[]; content?: { text?: unknown; encoding?: unknown } };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function list(title: string, pairs: unknown): unknown {
  if (!Array.isArray(pairs) || !pairs.length) return "";
  return html`<h3>${title}</h3><dl class="nc-kv">${(pairs as (Pair | null)[]).map(
    (p) => html`<div><dt>${String(p?.name ?? "")}</dt><dd>${String(p?.value ?? "")}</dd></div>`,
  )}</dl>`;
}

function body(title: string, text: unknown, encoding?: unknown): unknown {
  if (typeof text !== "string" || !text) return "";
  if (encoding === "base64") return html`<h3>${title}</h3><p class="ex-har-note">${S.base64}</p>`;
  const note = text.length > BODY_LIMIT ? html`<p class="ex-har-note">${S.cut(BODY_LIMIT, text.length)}</p>` : "";
  return html`<h3>${title}</h3><pre class="ex-har-body">${text.slice(0, BODY_LIMIT)}</pre>${note}`;
}

function detail(row: HarRow, entry: Entry | null): unknown {
  const [method, url, status, type, size, time] = row.cells;
  const request = entry?.request;
  const response = entry?.response;
  const general = [
    [S.url, url],
    [S.method, method],
    [S.status, `${status} ${String(response?.statusText ?? "")}`.trim()],
    [S.type, type],
    [S.size, formatSize(Number(size))],
    [S.time, `${time} ms`],
    [S.started, String(entry?.startedDateTime ?? "")],
  ].map(([name, value]) => ({ name, value }));
  return html`<div class="ex-har-head"><b>${S.detail}</b><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-act="close">${S.close}</button></div>${list(
    S.general,
    general,
  )}${list(S.query, request?.queryString)}${list(S.requestHeaders, request?.headers)}${body(S.requestBody, request?.postData?.text)}${
    request?.postData?.text ? "" : list(S.requestBody, request?.postData?.params)
  }${list(S.responseHeaders, response?.headers)}${body(S.responseBody, response?.content?.text, response?.content?.encoding)}`;
}

export const harViewer: Viewer = async (ctx) => {
  const text = ctx.text ?? "";
  const har = parseHar(text);
  if ("error" in har) {
    const truncated = ctx.state.buffers.of(ctx.tabId)?.meta?.get()?.truncated;
    const message = truncated ? S.truncated : har.error === "log.entries" ? S.noEntries : S.invalid(har.error);
    render(ctx.host, html`<div class="ex-banners">${bannerHtml({ key: "har", tone: "warn", title: "", text: message })}</div>`);
    return;
  }
  const entries = (JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as { log: { entries: (Entry | null)[] } }).log.entries;

  const split = splitBox(ctx.host, {
    vertical: true,
    min: [120, 120],
    defaults: [0.6, 0.4],
    label: S.split,
    onSizes: (next) => {
      sizes = next;
    },
  });
  let sizes: [number, number] = [0.6, 0.4];
  const [top, bottom] = split.panes;
  top.classList.add("ex-har-pane");
  bottom.classList.add("ex-har-detail");
  bottom.tabIndex = 0;

  const show = (index?: number) => {
    if (index === undefined) bottom.replaceChildren();
    else {
      render(bottom, detail(har.rows[index]!, entries[index] ?? null));
      bottom.scrollTop = 0;
    }
    split.set(sizes, index === undefined ? 0 : undefined);
  };
  show();

  // The table gives a cell's text only, and equal texts have the same class.
  const methods = new Map(har.rows.map((row) => [row.cells[0], row.methodClass]));
  const statuses = new Map(har.rows.map((row) => [row.cells[2], row.statusClass]));

  const table = mountTable(
    top,
    {
      header: S.columns,
      types: ["text", "text", "number", "text", "number", "number"],
      rows: har.rows.map((row) => row.cells),
    },
    {
      cell: (column, value) => {
        if (column === 0) return { method: methods.get(value!) ?? undefined };
        if (column === 2) return { status: statuses.get(value!) ?? undefined };
      },
      extra: S.summary(har.summary.count, formatSize(har.summary.bytes)),
      select: show,
    },
  );
  const close = () => {
    show();
    table.deselect();
  };
  bottom.addEventListener("click", (e) => {
    if ((e.target as Element).closest("button[data-act=close]")) close();
  });
  ctx.host.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && bottom.childElementCount) {
      e.preventDefault();
      close();
    }
  });

  return { focus: () => table.focus?.(), destroy: () => table.destroy() };
};
