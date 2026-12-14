import { rovingFocus } from "@kedalion/nocturne/roving-focus.js";
import type { BrowserNetworkEntry, NetworkDetail } from "@kedalion/contract/browser";
import { RpcError } from "../../../../ui/src/core/rpc";
import type { Signal } from "../../../../ui/src/core/signal";
import type { BrowserCtx } from "../../ctx";
import "../../css/devtools-detail.css";
import { detailStrings as S } from "../../strings/devtools-detail";
import { copyText } from "../../toolbar/menu";
import { toCurl } from "../curl";
import { formatSize, formatTime, grepLines, sliceBody, splitMatches, timingPhases } from "../netview";
import { decodeOperations, prettyBody } from "../ops";
import type { DevtoolsCtx } from "../types";

export interface DetailDeps {
  /** The selected request; undefined hides the detail. */
  entry: Signal<BrowserNetworkEntry | undefined>;
  /** Text of the list's body search, highlighted in the bodies; `""` when off. */
  bodySearch: Signal<string>;
  /** The close button. */
  onClose(): void;
}

type SubTab = "headers" | "request" | "response" | "timing";
const TABS: SubTab[] = ["headers", "request", "response", "timing"];
const MAX_HITS = 500;
const TEXT_MIME = /^text\/|[/+](json|xml)|javascript|ecmascript|x-www-form-urlencoded/i;

let mounts = 0;

type Child = Node | string;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) e.setAttribute(name, value);
  e.append(...children);
  return e;
}

const note = (text: string, tone?: "warn") => make("div", { class: "nc-devtools-msg", ...(tone ? { "data-tone": tone } : {}) }, text);

function button(label: string, onClick: () => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = make("button", { class: "nc-btn", "data-variant": "quiet", "data-size": "sm", type: "button", ...attrs }, label);
  b.addEventListener("click", onClick);
  return b;
}

function iconButton(icon: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = button("", onClick, { "data-icon": "", "aria-label": label, title: label });
  b.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
  return b;
}

function headerOf(headers: Record<string, string>, name: string): string | undefined {
  return Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
}

/** Text with the hits of `needle` in `<mark>`; `budget` is shared by all texts of one view. */
function marked(text: string, needle: string, budget: { left: number }): Child[] {
  return splitMatches(text, needle, budget.left).map((p) => {
    if (!p.hit) return p.text;
    budget.left--;
    return make("mark", {}, p.text);
  });
}

const pre = (text: string, needle: string, budget: { left: number }) => make("pre", { class: "br-dt-detail-pre" }, ...marked(text, needle, budget));

function decodeBase64(body: string): string | undefined {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

function pairs(rows: [string, string][]): HTMLElement {
  return make("dl", { class: "br-dt-detail-list" }, ...rows.map(([k, v]) => make("div", {}, make("dt", {}, k), make("dd", {}, v))));
}

function section(title: string, ...children: Child[]): HTMLElement {
  return make("section", {}, make("h4", {}, title), ...children);
}

function headerSection(title: string, headers: Record<string, string>): HTMLElement {
  const names = Object.keys(headers).sort((a, b) => a.localeCompare(b));
  return section(title, names.length ? pairs(names.map((n) => [n, headers[n]!])) : note(S.none));
}

function report(ctx: BrowserCtx, e: unknown, fallback: string): boolean {
  const text = e instanceof Error && e.message ? e.message : fallback;
  if (e instanceof RpcError && (e.kind === "invalid" || e.kind === "forbidden" || e.kind === "notfound")) {
    ctx.notice(text);
    return false;
  }
  ctx.error(text);
  return true;
}

async function copy(ctx: BrowserCtx, text: string): Promise<void> {
  try {
    await copyText(text);
    ctx.notice(S.copied);
  } catch (e) {
    report(ctx, e, S.copyFailed);
  }
}

/** Headers, Request, Response and Timing of one request. Spec: browser.md L322. Mock: browser-devtools.js L122-138. OLD: NetworkDetail.tsx. */
export function mountNetworkDetail(el: HTMLElement, dt: DevtoolsCtx, deps: DetailDeps): () => void {
  const ctx = dt.browser;
  const id = `br-dt-detail-${++mounts}`;
  let active: SubTab = "headers";
  let raw = false;
  let find = "";
  let slice = 0;
  let entry: BrowserNetworkEntry | undefined;
  let detail: NetworkDetail | null | undefined;
  let key: string | undefined;
  let done = false;
  let shown = "";
  let seq = 0;
  let failed = false;
  let disposed = false;

  const tabButtons = TABS.map((t) =>
    make("button", { type: "button", role: "tab", id: `${id}-${t}`, "aria-controls": `${id}-panel`, "aria-selected": String(t === active), "data-st": t, "data-item": "" }, S[t]),
  );
  const tablist = make("div", { class: "br-dt-detail-tabs", role: "tablist", "aria-label": S.tablist }, ...tabButtons);
  const curlButton = button(S.copyCurl, () => entry && void copyAsCurl(dt, entry), { "data-curl": "" });
  const closeButton = iconButton("x", S.close, () => deps.onClose());
  closeButton.setAttribute("data-close", "");
  const head = make("div", { class: "nc-devtools-sub" }, tablist, make("span", { class: "nc-devtools-grow" }), curlButton, closeButton);
  const panel = make("div", { class: "br-dt-detail-body", role: "tabpanel", id: `${id}-panel` });
  el.replaceChildren(head, panel);

  const select = (tab: HTMLElement): void => {
    const next = tab.getAttribute("data-st") as SubTab;
    if (next === active) return;
    active = next;
    render();
  };
  const onTab = (e: Event): void => {
    const tab = (e.target as Element).closest<HTMLElement>("[role=tab]");
    if (tab) select(tab);
  };
  tablist.addEventListener("click", onTab);
  tablist.addEventListener("focusin", onTab);
  const roving = rovingFocus(tablist, { items: "[role=tab]", orientation: "horizontal", typeahead: false, onActivate: select });

  const missing = (): HTMLElement => note(detail === null ? S.unavailable : S.loading);

  function headersView(e: BrowserNetworkEntry): Child[] {
    const general = section(
      S.general,
      pairs([
        [S.url, e.url],
        [S.method, e.method],
        [S.status, e.failed ?? String(e.status ?? "")],
      ]),
    );
    if (!detail) return [general, missing()];
    const out: Child[] = [general, headerSection(S.responseHeaders, detail.responseHeaders), headerSection(S.requestHeaders, detail.requestHeaders)];
    if (detail.blockedCookies?.length) out.push(section(S.blockedCookies, make("ul", { class: "br-dt-detail-list" }, ...detail.blockedCookies.map((c) => make("li", {}, c)))));
    return out;
  }

  function requestView(): Child[] {
    if (!detail) return [missing()];
    const post = detail.postData;
    if (!post) return [note(S.noPayload)];
    const decoded = prettyBody(post, headerOf(detail.requestHeaders, "content-type") ?? "");
    const needle = deps.bodySearch.get();
    const budget = { left: MAX_HITS };
    const rawButton = button(
      S.raw,
      () => {
        raw = !raw;
        render();
        panel.querySelector<HTMLElement>("[data-raw]")?.focus();
      },
      { "data-raw": "", "aria-pressed": String(raw) },
    );
    const out: Child[] = [make("div", { class: "br-dt-detail-tools" }, button(S.copyBody, () => void copy(ctx, decoded), { "data-copy": "" }), rawButton)];
    const operations = raw ? [] : decodeOperations(post);
    if (operations.length) {
      const items = operations.map((o) => make("li", {}, make("strong", {}, ...marked(o.operation, needle, budget)), " ", ...marked(o.args, needle, budget)));
      out.push(section(S.operations(operations.length), make("ol", { class: "br-dt-detail-list" }, ...items)));
    }
    out.push(pre(raw ? post : decoded, needle, budget));
    return out;
  }

  function textView(text: string): Child[] {
    const results = make("div");
    const input = make("input", { class: "nc-input", type: "text", spellcheck: "false", "data-find": "", "aria-label": S.find, placeholder: S.find });
    input.value = find;
    const position = make("span", { "data-slice": "" });
    const move = (by: number): void => {
      slice = sliceBody(text, slice + by).index;
      update();
    };
    const prev = iconButton("chevron-left", S.slicePrev, () => move(-1));
    prev.setAttribute("data-prev", "");
    const next = iconButton("chevron-right", S.sliceNext, () => move(1));
    next.setAttribute("data-next", "");
    const tools = make("div", { class: "br-dt-detail-tools" }, input);
    if (sliceBody(text, 0).count > 1) tools.append(prev, position, next);
    tools.append(button(S.copyBody, () => void copy(ctx, text), { "data-copy": "" }));

    function update(): void {
      const part = sliceBody(text, slice);
      position.textContent = S.slice(part.index + 1, part.count);
      prev.disabled = part.index === 0;
      next.disabled = part.index >= part.count - 1;
      const needle = find.trim();
      const budget = { left: MAX_HITS };
      if (!needle) {
        results.replaceChildren(pre(part.text, deps.bodySearch.get(), budget));
        return;
      }
      const grep = grepLines(text, needle);
      results.replaceChildren(note(S.findMatches(grep.matches)), pre(grep.lines.join("\n"), needle, budget));
    }
    input.addEventListener("input", () => {
      find = input.value;
      update();
    });
    update();
    return [tools, results];
  }

  function bodyView(e: BrowserNetworkEntry, d: NetworkDetail): Child[] {
    if (!d.body) return [note(S.noBody)];
    const contentType = headerOf(d.responseHeaders, "content-type") ?? "";
    const mime = e.mime ?? d.mime ?? contentType;
    if (!d.base64) return textView(prettyBody(d.body, mime || contentType));
    const text = TEXT_MIME.test(mime) ? decodeBase64(d.body) : undefined;
    if (mime.startsWith("image/")) {
      const image = make("img", { class: "br-dt-detail-image", alt: e.url, src: `data:${mime};base64,${d.body}` });
      return text === undefined ? [image] : [make("div", { class: "br-dt-detail-tools" }, button(S.copyBody, () => void copy(ctx, text), { "data-copy": "" })), image];
    }
    return text === undefined ? [note(S.binary)] : textView(prettyBody(text, mime));
  }

  function framesView(frames: unknown[]): HTMLElement {
    const items = frames.map((f) => {
      const frame = (f ?? {}) as { dir?: unknown; opcode?: unknown; payload?: unknown };
      return make("li", {}, `${frame.dir === "sent" ? S.sent : S.received} ${String(frame.opcode ?? "")} ${String(frame.payload ?? "")}`);
    });
    return section(S.frames(frames.length), make("ol", { class: "br-dt-detail-list" }, ...items));
  }

  function responseView(e: BrowserNetworkEntry): Child[] {
    if (!detail) return [missing()];
    const out: Child[] = [];
    if (detail.truncated) out.push(note(S.truncated, "warn"));
    const frames = detail.frames?.length ? detail.frames : undefined;
    if (detail.body || !frames) out.push(...bodyView(e, detail));
    if (frames) out.push(framesView(frames));
    return out;
  }

  function view(e: BrowserNetworkEntry): Child[] {
    switch (active) {
      case "headers":
        return headersView(e);
      case "request":
        return requestView();
      case "response":
        return responseView(e);
      case "timing":
        return [
          pairs([
            [S.time, formatTime(e.timing)],
            ...timingPhases(e.resourceTiming, e.timing).map(([phase, ms]): [string, string] => [S.phases[phase], formatTime(ms)]),
            [S.size, formatSize(e.size)],
          ]),
        ];
    }
  }

  function render(): void {
    if (disposed || !entry) return;
    for (const b of tabButtons) b.setAttribute("aria-selected", String(b.getAttribute("data-st") === active));
    panel.setAttribute("aria-labelledby", `${id}-${active}`);
    curlButton.disabled = !detail;
    panel.replaceChildren(...view(entry));
  }

  async function load(tab: string, entryId: number): Promise<void> {
    const n = ++seq;
    const stale = () => disposed || n !== seq;
    try {
      const r = await ctx.call("network.detail", { tab, id: entryId });
      if (stale()) return;
      detail = r.detail;
      if (failed) ctx.error(undefined);
      failed = false;
    } catch (e) {
      if (stale()) return;
      detail = null;
      failed = report(ctx, e, S.loadFailed);
    }
    render();
  }

  function onEntry(next: BrowserNetworkEntry | undefined): void {
    entry = next;
    el.hidden = !next;
    const tab = ctx.store.activeId.get();
    if (!next || tab === undefined) {
      key = undefined;
      detail = undefined;
      seq++;
      panel.replaceChildren();
      return;
    }
    const nextKey = `${tab}:${next.id}`;
    const changed = nextKey !== key;
    const finished = !changed && next.done && !done;
    const signature = JSON.stringify([next.method, next.url, next.status, next.failed, next.timing, next.size, next.mime]);
    const same = !changed && signature === shown;
    key = nextKey;
    done = next.done;
    shown = signature;
    if (changed) {
      detail = undefined;
      find = "";
      slice = 0;
      panel.scrollTop = 0;
    }
    if (!same) render();
    if (changed || finished) void load(tab, next.id);
  }

  const stopEntry = deps.entry.subscribe(onEntry);
  const stopSearch = deps.bodySearch.subscribe(() => {
    if (active === "request" || active === "response") render();
  });
  onEntry(deps.entry.get());

  return () => {
    disposed = true;
    stopEntry();
    stopSearch();
    roving.destroy();
    el.replaceChildren();
  };
}

/** "Copy as cURL" of a list row: loads the detail, copies, and says so on the notice line. Never rejects. */
export async function copyAsCurl(dt: DevtoolsCtx, entry: BrowserNetworkEntry): Promise<void> {
  const ctx = dt.browser;
  const tab = ctx.store.activeId.get();
  if (tab === undefined) return;
  try {
    const { detail } = await ctx.call("network.detail", { tab, id: entry.id });
    if (!detail) {
      ctx.notice(S.unavailable);
      return;
    }
    const body = detail.postData === undefined ? {} : { body: detail.postData };
    await copy(ctx, toCurl({ method: entry.method, url: entry.url, headers: detail.requestHeaders, ...body }));
  } catch (e) {
    report(ctx, e, S.copyFailed);
  }
}
