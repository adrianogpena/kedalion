/** The response panel: status line, body and headers of the last response, the pinned baseline and the diff against it. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { formatXml } from "../../../lex/src/http/format-xml";
import { diffResponses } from "../../../lex/src/http/response-diff";
import { renderMarkdown } from "../../../editor/src/markdown";
import { createViewer } from "../../../editor/src/viewer";
import { explorerCurlStrings as S } from "@kedalion/strings";
import type { ExplorerState } from "../types";
import { jsonViewer } from "../viewers/json-view";
import type { CurlResponse } from "./client";

/** What survives a remount; the baseline is one per tab, in memory. */
export interface ResponseMemory {
  response?: CurlResponse;
  error?: string;
  /** Parser warnings of the last run. */
  warnings: string[];
  baseline?: CurlResponse;
  view: "live" | "diff";
  tab: "body" | "headers";
  raw: boolean;
}

export interface ResponseOptions {
  state: ExplorerState;
  tabId: string;
  memory: ResponseMemory;
  sending(): boolean;
  cancel(): void;
  save(response: CurlResponse): void;
  copy(text: string): void;
  close(): void;
}

export interface ResponsePanel {
  draw(): void;
  destroy(): void;
}

export const statusTone = (status: number): string =>
  status >= 200 && status < 300 ? "ok" : status >= 300 && status < 400 ? "info" : status >= 400 && status < 500 ? "warn" : "crit";

export const duration = (ms: number): string => (ms < 1000 ? `${ms} ms` : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

export const bytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const mime = (type: string) => type.split(";")[0]!.trim().toLowerCase();

const button = (act: string, label: string, extra: unknown = "") =>
  html`<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-act="${act}" ${extra}>${label}</button>`;
const pressed = (on: boolean) => (on ? html`aria-pressed="true"` : html`aria-pressed="false"`);

export function mountResponse(host: HTMLElement, opts: ResponseOptions): ResponsePanel {
  const { memory } = opts;
  const doc = host.ownerDocument;
  host.innerHTML = `<div class="ex-curl-head"></div><div class="ex-curl-notes"></div><div class="ex-curl-content"></div>`;
  const head = host.querySelector<HTMLElement>(".ex-curl-head")!;
  const notes = host.querySelector<HTMLElement>(".ex-curl-notes")!;
  const content = host.querySelector<HTMLElement>(".ex-curl-content")!;
  /** What the content shows, so a redraw of the head keeps the body's fold and scroll state. */
  let shown = "";
  let dispose = () => {};

  function drawBody(response: CurlResponse, into: HTMLElement): void {
    if (response.text === undefined) return void render(into, html`<p class="ex-curl-empty">${S.binary}</p>`);
    const type = mime(response.contentType);
    const text = response.text;
    if (type === "text/markdown") {
      const view = renderMarkdown(into, { text, rawUrl: () => "", onLink: () => {}, mermaid: false });
      dispose = () => view.destroy();
      return;
    }
    let pretty: string | undefined;
    let json = false;
    try {
      pretty = JSON.stringify(JSON.parse(text), null, 2);
      json = true;
    } catch {
      if (type.includes("xml")) {
        try {
          pretty = formatXml(text);
        } catch {
          pretty = undefined;
        }
      }
    }
    const bar = doc.createElement("div");
    bar.className = "ex-curl-line";
    const body = doc.createElement("div");
    body.className = "ex-curl-body";
    into.replaceChildren(bar, body);
    render(bar, html`${pretty === undefined ? "" : button("raw", memory.raw ? (json ? S.tree : S.pretty) : S.raw, pressed(memory.raw))}${button("copy-body", S.copyAll)}`);
    if (json && !memory.raw) {
      void jsonViewer({ host: body, text, state: opts.state, tabId: opts.tabId } as never);
      return;
    }
    const code = pretty !== undefined && (json || !memory.raw) ? pretty : text;
    const view = createViewer(body, { code, language: json ? "json" : type.includes("xml") ? "xml" : undefined });
    dispose = () => view.destroy();
  }

  function drawDiff(base: CurlResponse, live: CurlResponse): void {
    const diff = diffResponses(base, live);
    const { status, time, size, headers, body } = diff;
    const delta = `${time.delta >= 0 ? "+" : "-"}${duration(Math.abs(time.delta))}`;
    const changes = headers.added.length + headers.removed.length + headers.changed.length;
    render(
      content,
      html`<div class="ex-curl-diff">${diff.same ? html`<p>${S.noChanges}</p>` : ""}
      <dl><dt>${S.diffStatus}</dt><dd>${status.changed ? `${status.from} -> ${status.to}` : String(status.to)}</dd>
      <dt>${S.diffTime}</dt><dd>${duration(time.to)} (${delta})</dd>
      <dt>${S.diffSize}</dt><dd>${size.from === size.to ? bytes(size.to) : `${bytes(size.from)} -> ${bytes(size.to)}`}</dd>
      ${
        changes
          ? html`<dt>${S.diffHeaders}</dt><dd>${headers.added.map(([n, v]) => html`<div data-kind="add">+ ${n}: ${v}</div>`)}${headers.removed.map(([n, v]) => html`<div data-kind="del">- ${n}: ${v}</div>`)}${headers.changed.map(([n, from, to]) => html`<div>${n}: <span data-kind="del">${from}</span> -> <span data-kind="add">${to}</span></div>`)}</dd>`
          : ""
      }</dl>
      ${base.text === undefined && live.text === undefined ? html`<p class="ex-dim">${S.diffBinary}</p>` : ""}
      ${body?.partial || base.truncated || live.truncated ? html`<p class="ex-dim">${S.diffPartial}</p>` : ""}
      ${body && !diff.same ? html`<pre>${body.lines.map((l) => html`<div data-kind="${l.kind}">${l.text || " "}</div>`)}</pre>` : ""}</div>`,
    );
  }

  function drawHeaders(response: CurlResponse): void {
    render(
      content,
      html`<div class="ex-curl-line">${button("copy-headers", S.copyAll)}</div><table><thead><tr><th>${S.headerName}</th><th>${S.headerValue}</th></tr></thead><tbody>${response.headers.map(([n, v]) => html`<tr><td>${n}</td><td>${v}</td></tr>`)}</tbody></table>`,
    );
  }

  function drawContent(): void {
    const { response, baseline, view, tab, raw } = memory;
    const diffing = view === "diff" && !!baseline && !!response;
    const key = JSON.stringify([response?.id, baseline?.id, diffing, tab, raw, opts.sending()]);
    if (key === shown) return;
    shown = key;
    dispose();
    dispose = () => {};
    content.replaceChildren();
    if (!response) return;
    if (diffing) return drawDiff(baseline, response);
    if (tab === "headers") return drawHeaders(response);
    const into = doc.createElement("div");
    into.className = "ex-curl-preview";
    content.append(into);
    drawBody(response, into);
  }

  function draw(): void {
    const { response, baseline, view, tab, error, warnings } = memory;
    const sending = opts.sending();
    render(
      head,
      html`<div class="ex-curl-line"><b>${S.response}</b>${
        sending ? html`<span class="nc-spin" aria-hidden="true"></span><span class="ex-dim" role="status">${S.sending}</span>${button("cancel", S.cancel)}` : ""
      }<span class="ex-grow"></span>${button("close", S.close)}</div>
      ${
        response
          ? html`<div class="ex-curl-line"><span class="nc-badge nc-tone-${statusTone(response.status)}" data-status>${response.status} ${response.statusText}</span>
          ${button("live", S.live, pressed(view === "live" || !baseline))}${button("diff", S.diff, html`${pressed(view === "diff" && !!baseline)} ${baseline ? "" : "disabled"} title="${baseline ? S.diff : S.noBaseline}"`)}
          ${button("pin", baseline ? S.pinned : S.pin, html`${pressed(!!baseline)} title="${baseline ? S.unpin : S.pin}"`)}
          <span class="ex-dim" title="${S.timing}">${duration(response.ms)} / ${duration(response.totalMs)}</span><span class="ex-dim">${bytes(response.size)}</span>
          <span class="ex-grow"></span>${button("save", S.save)}</div>
          <div class="ex-curl-tabs" role="tablist">${(["body", "headers"] as const).map(
            (id) => html`<button type="button" class="ex-curl-tab" role="tab" data-act="tab-${id}" aria-selected="${String(tab === id)}">${id === "body" ? S.bodyTab : `${S.headersTab} (${response.headers.length})`}</button>`,
          )}</div>`
          : ""
      }`,
    );
    render(
      notes,
      html`${error ? html`<p class="ex-curl-error" role="alert">${error}</p>` : ""}${warnings.map((w) => html`<p class="ex-curl-warn">${w}</p>`)}${
        response?.truncated ? html`<p class="ex-curl-warn">${S.truncated(bytes(response.size))}</p>` : ""
      }`,
    );
    drawContent();
  }

  head.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("button[data-act]")?.dataset.act;
    const { response } = memory;
    if (act === "cancel") return opts.cancel();
    if (act === "close") return opts.close();
    if (!act || !response) return;
    if (act === "save") return opts.save(response);
    if (act === "live" || act === "diff") memory.view = act;
    else if (act === "pin") {
      memory.baseline = memory.baseline ? undefined : response;
      memory.view = "live";
    } else if (act.startsWith("tab-")) {
      memory.tab = act.slice(4) as ResponseMemory["tab"];
      memory.view = "live";
    }
    draw();
  });
  content.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("button[data-act]")?.dataset.act;
    const { response } = memory;
    if (!response) return;
    if (act === "raw") {
      memory.raw = !memory.raw;
      draw();
    } else if (act === "copy-body") opts.copy(response.text ?? "");
    else if (act === "copy-headers") opts.copy(response.headers.map(([n, v]) => `${n}: ${v}`).join("\n"));
  });

  return { draw, destroy: () => dispose() };
}
