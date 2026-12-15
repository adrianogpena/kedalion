/** The tree preview of a JSON draft (explorer.md L223): fold, search, copy path; invalid JSON shows the parser message above the source. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { copyText } from "@kedalion/nocturne/clipboard-copy.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerJsonStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

/** Children drawn at once; the rest come with "Show more". */
export const PAGE = 200;
/** "Expand all" stops opening nodes after this many rows. */
export const EXPAND_LIMIT = 5000;
export const MAX_MATCHES = 5000;
const LONG_STRING = 200;

export type Segment = string | number;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A JSONPath for the segments: `$.a[2]["b c"]`. */
export function pathOf(segments: readonly Segment[]): string {
  let path = "$";
  for (const s of segments) {
    if (typeof s === "number") path += `[${s}]`;
    else if (IDENTIFIER.test(s)) path += `.${s}`;
    else path += `[${JSON.stringify(s)}]`;
  }
  return path;
}

/** Full-line `//` comments are dropped on a second try; a JSON string cannot span lines, so none is hit. */
export function parseJson(text: string): { value: unknown } | { error: string } {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    return { value: JSON.parse(source) };
  } catch (e) {
    try {
      return { value: JSON.parse(source.replace(/^[ \t]*\/\/.*$/gm, "")) };
    } catch {
      return { error: (e as Error).message };
    }
  }
}

const isContainer = (v: unknown): v is object => typeof v === "object" && v !== null;
const entriesOf = (v: object): [Segment, unknown][] => (Array.isArray(v) ? v.map((item, i) => [i, item]) : Object.entries(v));

/** Paths, in document order, of the rows whose key or value contains `query` (lower case). */
export function findMatches(root: unknown, query: string): Segment[][] {
  const matches: Segment[][] = [];
  const walk = (key: Segment | undefined, value: unknown, path: Segment[]): void => {
    if (matches.length >= MAX_MATCHES) return;
    if ((key !== undefined && String(key).toLowerCase().includes(query)) || (!isContainer(value) && String(value).toLowerCase().includes(query))) matches.push(path);
    if (isContainer(value)) for (const [k, v] of entriesOf(value)) walk(k, v, [...path, k]);
  };
  walk(undefined, root, []);
  return matches;
}

function marked(text: string, query: string): unknown {
  if (!query) return text;
  const lower = text.toLowerCase();
  const parts: unknown[] = [];
  let from = 0;
  for (let i = lower.indexOf(query); i >= 0; i = lower.indexOf(query, from)) {
    parts.push(text.slice(from, i), html`<mark>${text.slice(i, i + query.length)}</mark>`);
    from = i + query.length;
  }
  parts.push(text.slice(from));
  return html`${parts}`;
}

interface Node {
  key: Segment | undefined;
  value: unknown;
  path: Segment[];
  /** The key and value of the row. */
  text: HTMLElement;
  details?: HTMLDetailsElement;
  children: Node[];
  full?: boolean;
}

export const jsonViewer: Viewer = async (ctx) => {
  const text = ctx.text ?? "";
  const parsed = parseJson(text);
  const doc = ctx.host.ownerDocument;
  if ("error" in parsed) {
    const truncated = ctx.state.buffers.of(ctx.tabId)?.meta?.get()?.truncated;
    render(
      ctx.host,
      html`<div class="ex-banners">${bannerHtml({ key: "json", tone: "warn", title: "", text: truncated ? S.truncated : parsed.error })}</div><pre class="ex-hex ex-json-source" tabindex="0">${text}</pre>`,
    );
    return;
  }

  const button = (act: string, label: string, content: unknown) =>
    html`<button type="button" class="nc-btn" data-variant="quiet" data-size="sm" data-act="${act}" aria-label="${label}" title="${label}">${content}</button>`;
  const icon = (name: string) => html`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  render(
    ctx.host,
    html`<div class="ex-strip">${button("expand", S.expandAll, S.expandAll)}${button("collapse", S.collapseAll, S.collapseAll)}<span class="ex-grow"></span><div class="nc-input-wrap"><input class="nc-input" type="search" placeholder="${S.search}" aria-label="${S.search}"></div><span class="ex-table-sum" aria-live="polite"></span>${button("prev", S.previous, icon("chevron-up"))}${button("next", S.next, icon("chevron-down"))}</div><div class="ex-scroll"><div class="nc-fv-json"></div></div>`,
  );
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => ctx.host.querySelector<T>(selector)!;
  const input = $<HTMLInputElement>("input");
  const count = $(".ex-table-sum");
  const tree = $(".nc-fv-json");

  let query = "";
  let matches: Segment[][] = [];
  let at = 0;
  let current: HTMLElement | undefined;
  /** Every drawn row, so a new query can mark them. */
  const nodes: Node[] = [];
  const byElement = new WeakMap<Element, Node>();

  function label(node: Node): void {
    const { key, value } = node;
    let shown: unknown;
    if (isContainer(value)) shown = html`<span class="ex-json-count">${Array.isArray(value) ? `Array(${value.length})` : `{${Object.keys(value).length}}`}</span>`;
    else if (typeof value === "string") {
      const cut = !node.full && value.length > LONG_STRING && !(query && value.toLowerCase().includes(query));
      shown = html`<span class="t-s">"${marked(cut ? value.slice(0, LONG_STRING) : value, query)}${cut ? "…" : ""}"</span>${cut ? button("more", S.more, S.more) : ""}`;
    } else shown = html`<span class="${typeof value === "number" ? "t-n" : "t-k"}">${marked(String(value), query)}</span>`;
    render(node.text, html`${key === undefined ? "" : html`<span class="k">${marked(String(key), query)}</span>: `}${shown}`);
  }

  function build(key: Segment | undefined, value: unknown, path: Segment[]): { node: Node; element: HTMLElement } {
    const row = doc.createElement("span");
    row.className = "ex-json-row";
    render(row, html`<span></span><span class="ex-json-acts">${button("copy-value", S.copyValue, icon("copy"))}${button("copy-path", S.copyPath, "$")}</span>`);
    const node: Node = { key, value, path, text: row.firstElementChild as HTMLElement, children: [] };
    nodes.push(node);
    byElement.set(row, node);
    label(node);
    if (!isContainer(value)) return { node, element: row };
    const details = doc.createElement("details");
    const summary = doc.createElement("summary");
    summary.append(row);
    details.append(summary, doc.createElement("ul"));
    node.details = details;
    byElement.set(details, node);
    return { node, element: details };
  }

  /** Draws the children of an open node, at least `wanted` of them, in pages. */
  function fill(node: Node, wanted: number): void {
    const entries = entriesOf(node.value as object);
    const end = Math.min(entries.length, Math.max(1, Math.ceil(wanted / PAGE)) * PAGE);
    if (end <= node.children.length) return;
    const list = node.details!.querySelector(":scope > ul")!;
    list.querySelector(":scope > .ex-json-rest")?.remove();
    for (const [k, v] of entries.slice(node.children.length, end)) {
      const child = build(k, v, [...node.path, k]);
      const item = doc.createElement("li");
      item.append(child.element);
      list.append(item);
      node.children.push(child.node);
    }
    const left = entries.length - end;
    if (!left) return;
    const rest = doc.createElement("li");
    rest.className = "ex-json-rest";
    render(rest, button("rest", S.showMore(Math.min(PAGE, left), left), S.showMore(Math.min(PAGE, left), left)));
    list.append(rest);
  }

  function open(node: Node): void {
    fill(node, node.children.length || PAGE);
    node.details!.open = true;
  }

  const root = build(undefined, parsed.value, []);
  tree.append(root.element);
  if (root.node.details) open(root.node);

  function expandAll(): void {
    const queue = [root.node];
    for (let i = 0; i < queue.length; i++) {
      if (nodes.length >= EXPAND_LIMIT) return ctx.state.deps.notify.notice(S.expandCapped(nodes.length));
      const node = queue[i]!;
      if (!node.details) continue;
      open(node);
      for (const child of node.children) queue.push(child);
    }
  }

  /** Opens the way to the current match and marks it. */
  function show(): void {
    current?.removeAttribute("data-current");
    current = undefined;
    const path = matches[at];
    count.textContent = !query ? "" : path ? S.matches(at + 1, matches.length, matches.length >= MAX_MATCHES) : S.noMatches;
    if (!path) return;
    let node = root.node;
    for (const segment of path) {
      const value = node.value as object;
      const index = Array.isArray(value) ? (segment as number) : Object.keys(value).indexOf(segment as string);
      fill(node, index + 1);
      node.details!.open = true;
      node = node.children[index]!;
    }
    current = node.text.parentElement!;
    current.setAttribute("data-current", "");
    current.scrollIntoView?.({ block: "nearest" });
  }

  function search(): void {
    query = input.value.trim().toLowerCase();
    matches = query ? findMatches(root.node.value, query) : [];
    at = 0;
    for (const node of nodes) label(node);
    show();
  }

  function step(by: 1 | -1): void {
    if (!matches.length) return;
    at = (at + by + matches.length) % matches.length;
    show();
  }

  async function copy(value: string, done: string): Promise<void> {
    ctx.state.deps.notify.notice((await copyText(value)) ? done : S.copyFailed);
  }

  input.addEventListener("input", search);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape" && input.value) {
      input.value = "";
      search();
    } else return;
    e.preventDefault();
  });
  ctx.host.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      input.focus();
      input.select();
    }
  });
  ctx.host.addEventListener("click", (e) => {
    const target = e.target as Element;
    const act = target.closest<HTMLElement>("button[data-act]")?.dataset.act;
    const summary = target.closest("summary");
    // Folding is done here, so the children exist before the node opens.
    if (summary || act) e.preventDefault();
    const node = byElement.get(target.closest(".ex-json-row") ?? tree);
    if (act === "expand") expandAll();
    else if (act === "collapse") for (const n of nodes) n.details && n !== root.node && (n.details.open = false);
    else if (act === "prev") step(-1);
    else if (act === "next") step(1);
    else if (act === "rest") {
      const owner = byElement.get(target.closest("details")!)!;
      fill(owner, owner.children.length + 1);
    } else if (act === "more") {
      node!.full = true;
      label(node!);
    } else if (act === "copy-value") void copy(typeof node!.value === "string" ? node!.value : JSON.stringify(node!.value, null, 2), S.copiedValue);
    else if (act === "copy-path") void copy(pathOf(node!.path), S.copiedPath(pathOf(node!.path)));
    else if (summary) {
      const owner = byElement.get(summary.parentElement!)!;
      if (owner.details!.open) owner.details!.open = false;
      else open(owner);
    }
  });

  return { focus: () => (tree.querySelector<HTMLElement>("summary") ?? input).focus(), destroy: () => {} };
};
