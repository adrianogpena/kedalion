/** The side panel of a `.curl` file: its requests (outline), the request at the cursor and the variables it uses. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { exportCurl, type CurlExportFormat } from "../../../lex/src/http/curl-export";
import { curlAt } from "../../../lex/src/http/curl-file";
import { type CurlItem, curlBodyRange, curlNotes, curlOutline, curlVariables, quoteCurlBody } from "../../../lex/src/http/curl-outline";
import { formatXml } from "../../../lex/src/http/format-xml";
import { type ImportedRequest, parseCurl } from "../../../lex/src/http/parse-curl";
import { createViewer } from "../../../editor/src/viewer";
import type { MenuEntry } from "../actions/menu";
import { openMenu } from "../actions/menu-view";
import { explorerCurlStrings as S } from "@kedalion/strings";
import type { CurlEnvVar } from "./client";
import { references, variableInfo } from "./variables";

export type SideTab = "requests" | "request" | "vars";

/** What survives a remount. */
export interface SideMemory {
  tab: SideTab;
  filter: string;
  closed: Set<string>;
}

export interface SideOptions {
  memory: SideMemory;
  text(): string;
  cursor(): number;
  vars(): readonly CurlEnvVar[];
  envName(): string | undefined;
  readOnly(): boolean;
  jump(line: number): void;
  run(): void;
  write(from: number, to: number, text: string): void;
  copy(text: string): void;
  close(): void;
}

export interface Side {
  draw(): void;
  destroy(): void;
}

const COPY_AS: [CurlExportFormat, string][] = [
  ["fetch", "fetch"],
  ["powershell", "PowerShell"],
  ["http", ".http"],
];

export function tryParse(command: string): ImportedRequest | undefined {
  try {
    return parseCurl(command);
  } catch {
    return undefined;
  }
}

function formatBody(body: string, lang: string): { pretty?: string; small?: string } {
  if (lang === "xml") {
    let pretty: string | undefined;
    try {
      pretty = formatXml(body);
    } catch {
      return {};
    }
    return { pretty, small: body.replace(/>\s+</g, "><").trim() };
  }
  if (lang !== "json") return {};
  try {
    const value: unknown = JSON.parse(body);
    return { pretty: JSON.stringify(value, null, 2), small: JSON.stringify(value) };
  } catch {
    return {};
  }
}

const withVars = (text: string, vars: readonly CurlEnvVar[]) => {
  const parts: unknown[] = [];
  let at = 0;
  for (const ref of references(text)) {
    const info = variableInfo(ref.name, vars);
    parts.push(text.slice(at, ref.from), html`<span class="ex-curl-var" data-defined="${String(info.defined)}" title="${info.title}">${text.slice(ref.from, ref.to)}</span>`);
    at = ref.to;
  }
  parts.push(text.slice(at));
  return html`${parts}`;
};
const method = (name: string) => html`<span class="ex-curl-m" data-method="${name}">${name}</span>`;
const button = (act: string, label: string, extra: unknown = "") =>
  html`<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-act="${act}" ${extra}>${label}</button>`;

export function mountSide(host: HTMLElement, opts: SideOptions): Side {
  const doc = host.ownerDocument;
  const { memory } = opts;
  host.innerHTML = `<div class="ex-curl-tabs" role="tablist"></div><div class="ex-curl-find" hidden><input class="nc-input" type="search" spellcheck="false"></div><div class="ex-curl-scroll" role="tabpanel"></div>`;
  const tabs = host.querySelector<HTMLElement>(".ex-curl-tabs")!;
  const find = host.querySelector<HTMLElement>(".ex-curl-find")!;
  const input = find.querySelector("input")!;
  const body = host.querySelector<HTMLElement>(".ex-curl-scroll")!;
  input.value = memory.filter;
  let items: CurlItem[] = [];
  let outlined: string | undefined;
  let closeMenu = () => {};

  function outline(): CurlItem[] {
    const text = opts.text();
    if (text !== outlined) {
      outlined = text;
      items = curlOutline(text);
    }
    return items;
  }

  const row = (item: CurlItem, depth: number, current: number | undefined, folder: boolean) =>
    html`<button type="button" class="ex-curl-row" data-from="${item.from}" style="--depth:${depth}" title="${item.method} ${item.url}" aria-current="${String(item.from === current)}">${method(item.method)}<span class="ex-curl-name">${item.name}</span>${folder && item.folder.length ? html`<span class="ex-dim">${item.folder.join(" / ")}</span>` : ""}</button>`;

  function tree(list: CurlItem[], depth: number, key: string, current: number | undefined): unknown[] {
    const folders = new Map<string, CurlItem[]>();
    for (const item of list) {
      const name = item.folder[depth];
      if (name === undefined) continue;
      folders.set(name, [...(folders.get(name) ?? []), item]);
    }
    const out: unknown[] = [];
    for (const [name, inside] of folders) {
      const id = `${key}/${name}`;
      const open = !memory.closed.has(id);
      out.push(
        html`<button type="button" class="ex-curl-row" data-folder="${id}" style="--depth:${depth}" aria-expanded="${String(open)}"><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-${open ? "down" : "right"}"/></svg><span class="ex-curl-name">${name}</span></button>`,
      );
      if (open) out.push(...tree(inside, depth + 1, id, current));
    }
    for (const item of list) if (item.folder.length === depth) out.push(row(item, depth, current, false));
    return out;
  }

  function drawRequests(): unknown {
    const all = outline();
    input.placeholder = S.filter(all.length);
    input.setAttribute("aria-label", S.filter(all.length));
    if (!all.length) return html`<p class="ex-curl-empty">${S.noRequests}</p>`;
    const current = curlAt(opts.text(), opts.cursor())?.from;
    const needle = memory.filter.trim().toLowerCase();
    if (!needle) return tree(all, 0, "", current);
    const found = all.filter((i) => `${i.folder.join(" ")} ${i.name} ${i.method} ${i.url}`.toLowerCase().includes(needle));
    return found.length ? found.map((i) => row(i, 0, current, true)) : html`<p class="ex-curl-empty">${S.noMatch}</p>`;
  }

  function drawCard(): void {
    const command = curlAt(opts.text(), opts.cursor());
    const parsed = command && tryParse(command.text);
    if (!command || !parsed) return void render(body, html`<p class="ex-curl-empty">${S.notCurl}</p>`);
    const { draft, auth } = parsed;
    const vars = opts.vars();
    const form = draft.bodyLang === "form" || draft.bodyLang === "multipart";
    const notes = curlNotes(opts.text(), command.from);
    const editable = !form && curlBodyRange(command.text) !== null;
    const formatted = editable ? formatBody(draft.body, draft.bodyLang) : {};
    const write = (act: string, label: string, value: string | undefined) =>
      value === undefined ? "" : button(act, label, value === draft.body || opts.readOnly() ? "disabled" : "");
    const rows = (list: { name: string; value: string }[]) => list.map((h) => html`<tr><th>${h.name}</th><td>${withVars(h.value, vars)}</td></tr>`);
    render(
      body,
      html`<div class="ex-curl-card"><div class="ex-curl-line">${method(draft.method)}<span class="ex-curl-url">${withVars(draft.url, vars)}</span></div>
      <div class="ex-curl-line">${button("run", S.run)}<span class="ex-dim">${S.copyAs}</span>${COPY_AS.map(([format, label]) => button(`copy-${format}`, label))}</div>
      <h4>${S.headers(draft.headers.length)}</h4>
      <table><tbody>${rows(draft.headers)}${auth ? rows([{ name: "Authorization", value: auth }]) : ""}${notes.map((n) => html`<tr><th colspan="2" class="ex-dim">${n}</th></tr>`)}</tbody></table>
      ${
        form
          ? html`<h4>${S.body(draft.bodyLang)}</h4><table><tbody>${rows(draft.form ?? [])}</tbody></table>`
          : draft.body !== ""
            ? html`<h4>${S.body(draft.bodyLang)}${editable ? "" : html` <span class="ex-dim">· ${S.bodyReadOnly}</span>`}</h4>
              <div class="ex-curl-line">${write("format", S.format, formatted.pretty)}${write("minify", S.minify, formatted.small)}</div><div data-code></div>`
            : ""
      }</div>`,
    );
    const code = body.querySelector<HTMLElement>("[data-code]");
    if (code) createViewer(code, { code: draft.body, language: draft.bodyLang === "text" ? undefined : draft.bodyLang });
  }

  function drawVars(): unknown {
    const list = curlVariables(opts.text());
    if (!list.length) return html`<p class="ex-curl-empty">${S.noVars}</p>`;
    const vars = opts.vars();
    const env = opts.envName();
    const missing = list.filter((v) => !variableInfo(v.name, vars).defined).length;
    return html`<p class="ex-curl-empty">${env ? S.varsEnv(env, missing) : S.varsNoEnv}</p>${list.map((v) => {
      const info = variableInfo(v.name, vars);
      return html`<div class="ex-curl-varrow"><span class="ex-curl-var" data-defined="${String(info.defined)}">{{${v.name}}}</span><span class="ex-dim">×${v.count}</span><span class="ex-dim">${info.title.slice(v.name.length).replace(/^ (=|·) /, "")}</span></div>`;
    })}`;
  }

  function draw(): void {
    const count = outline().length;
    const labels: [SideTab, string][] = [
      ["requests", S.tabRequests(count)],
      ["request", S.tabRequest],
      ["vars", S.tabVars],
    ];
    render(
      tabs,
      html`${labels.map(([id, label]) => html`<button type="button" class="ex-curl-tab" role="tab" data-tab="${id}" aria-selected="${String(memory.tab === id)}">${label}</button>`)}<span class="ex-grow"></span><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-act="close" aria-label="${S.closeSide}" title="${S.closeSide}"><svg class="nc-icon" aria-hidden="true"><use href="#i-x"/></svg></button>`,
    );
    find.hidden = memory.tab !== "requests";
    if (memory.tab === "request") drawCard();
    else render(body, html`${memory.tab === "requests" ? drawRequests() : drawVars()}`);
  }

  function copyAs(from: number, format: CurlExportFormat): void {
    const command = curlAt(opts.text(), from);
    const parsed = command && tryParse(command.text);
    if (parsed) opts.copy(exportCurl(parsed, format));
  }

  function act(name: string): void {
    if (name === "close") return opts.close();
    if (name === "run") return opts.run();
    const command = curlAt(opts.text(), opts.cursor());
    if (!command) return;
    if (name.startsWith("copy-")) return copyAs(command.from, name.slice(5) as CurlExportFormat);
    const parsed = tryParse(command.text);
    const range = curlBodyRange(command.text);
    if (!parsed || !range) return;
    const next = formatBody(parsed.draft.body, parsed.draft.bodyLang);
    const value = name === "format" ? next.pretty : next.small;
    if (value !== undefined) opts.write(command.from + range.from, command.from + range.to, quoteCurlBody(value));
  }

  host.addEventListener("click", (e) => {
    const at = (e.target as Element).closest<HTMLElement>("button");
    if (!at) return;
    const { tab, from, folder, act: name } = at.dataset;
    if (tab) memory.tab = tab as SideTab;
    else if (folder !== undefined) {
      if (!memory.closed.delete(folder)) memory.closed.add(folder);
    } else if (from !== undefined) {
      const item = items.find((i) => i.from === Number(from));
      return item && opts.jump(item.line);
    } else if (name) return act(name);
    draw();
  });

  body.addEventListener("contextmenu", (e) => {
    const at = (e.target as Element).closest<HTMLElement>("[data-from]");
    const item = at && items.find((i) => i.from === Number(at.dataset.from));
    if (!item) return;
    e.preventDefault();
    const entries: MenuEntry[] = [
      { label: S.goTo, run: () => opts.jump(item.line) },
      { label: S.copyUrl, icon: "copy", run: () => opts.copy(item.url) },
      ...COPY_AS.map(([format, label]): MenuEntry => ({ label: `${S.copyAs} ${label}`, icon: "copy", run: () => copyAs(item.from, format) })),
    ];
    closeMenu();
    closeMenu = openMenu(doc, S.panel, entries, e.clientX, e.clientY);
  });

  input.addEventListener("input", () => {
    memory.filter = input.value;
    draw();
  });

  return { draw, destroy: () => closeMenu() };
}
