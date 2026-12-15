/** `PanesOptions.content` for the routes `diff` (compare two files) and `changes` (Show diff). */
import { setBanners } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import type { GitBranches, GitCommit } from "../../../contract/src/explorer";
import { createDiff, type Diff, type DiffMode } from "../../../editor/src/diff";
import { resolveLanguage } from "../../../editor/src/languages";
import { baseName } from "../actions/paths";
import { type Association, languageFor } from "../model/kinds";
import type { TabView } from "../panes";
import { explorerDiffStrings as S } from "@kedalion/strings";
import type { ExplorerState, Route, Tab } from "../types";
import { type DiffBase, type DiffRoute, type DiffSides, loadSides } from "./load";
import "./diff.css";

/** Shared by every diff tab until the app closes. */
let ignoreWhitespace = false;

const icon = (name: string) => html`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export function mountDiffTab(state: ExplorerState, host: HTMLElement, tab: Tab<Route>): TabView {
  if (tab.route.kind !== "diff" && tab.route.kind !== "changes") throw new Error(`Not a diff tab: ${tab.route.kind}`);
  const route: DiffRoute = tab.route;
  const { deps, changes, workspace } = state;
  /** The side on disk that Open file opens and that names the language. */
  const target = route.kind === "changes" ? { project: route.project, path: route.path } : route.right;
  const watched = route.kind === "changes" ? [target] : [route.left, route.right];

  let base: DiffBase = "head";
  let mode: DiffMode = deps.setting<string | undefined>("explorer.diffMode") === "split" ? "split" : "inline";
  let wholeFile = false;
  let wrap = deps.setting<boolean | undefined>("editor.wordWrap") !== false;
  let diff: Diff | undefined;
  let branches: GitBranches["branches"] = [];
  let commits: GitCommit[] = [];
  let visible = false;
  let stale = false;
  let generation = 0;
  let destroyed = false;

  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-view ex-diff";
  root.innerHTML = String(html`<div class="nc-dv-bar" role="toolbar" aria-label="${S.options}">${
    route.kind === "changes"
      ? html`<select class="nc-input" data-base aria-label="${S.base}" title="${S.base}"></select>`
      : html`<b>${baseName(route.left.path)}</b><span class="ex-dim">↔</span><b>${baseName(route.right.path)}</b>`
  }<button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-icon data-act="prev" title="${S.prev} (Shift+F7)" aria-label="${S.prev}">${icon("arrow-up")}</button><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-icon data-act="next" title="${S.next} (F7)" aria-label="${S.next}">${icon("arrow-down")}</button><output class="nc-dv-count" aria-live="polite"></output><span class="ex-diff-lines"></span><span class="ex-grow"></span>${(
    [["whole", S.wholeFile], ["wrap", S.wrap], ["space", S.ignoreSpace]] as const
  ).map(([id, label]) => html`<label class="nc-check"><input type="checkbox" data-opt="${id}"> ${label}</label>`)}<fieldset class="nc-seg" aria-label="${S.layout}">${(
    [["inline", S.inline], ["split", S.split]] as const
  ).map(([id, label]) => html`<label><input type="radio" name="ex-diff-${tab.id}" value="${id}">${label}</label>`)}</fieldset><button type="button" class="nc-btn" data-size="sm" data-act="open">${S.openFile}</button></div><div class="ex-banners"></div><div class="ex-diff-body"></div>`);
  host.append(root);
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const banners = $(".ex-banners");
  const body = $(".ex-diff-body");
  const select = root.querySelector<HTMLSelectElement>("select[data-base]");

  const checked = (id: string, on: boolean) => ($<HTMLInputElement>(`[data-opt="${id}"]`).checked = on);
  checked("whole", wholeFile);
  checked("wrap", wrap);
  checked("space", ignoreWhitespace);
  $<HTMLInputElement>(`input[value="${mode}"]`).checked = true;

  function drawCounts(): void {
    const stats = diff?.stats();
    $(".nc-dv-count").textContent = stats ? S.position(stats.index + 1, stats.total) : "";
    render($(".ex-diff-lines"), stats ? html`<span class="ex-diff-add">+${stats.added}</span> <span class="ex-diff-del">−${stats.removed}</span>` : html``);
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-act="prev"], [data-act="next"]')) button.disabled = !stats?.total;
  }

  let options = "";
  function drawBases(): void {
    if (!select) return;
    const group = (label: string, items: { value: string; text: string }[]) =>
      items.length ? html`<optgroup label="${label}">${items.map((i) => html`<option value="${i.value}">${i.text}</option>`)}</optgroup>` : "";
    const view = html`<option value="head">${S.head}</option><option value="index">${S.staged}</option>${group(
      S.branches,
      branches.map((b) => ({ value: b.hash, text: b.name })),
    )}${group(S.commits, commits.map((c) => ({ value: c.hash, text: `${c.short} ${c.subject.slice(0, 60)}` })))}`;
    const markup = String(view);
    if (markup === options) return;
    options = markup;
    render(select, view);
    select.value = base;
  }

  async function loadBases(): Promise<void> {
    if (!select) return;
    try {
      const [refs, log] = await Promise.all([
        deps.call("git.branches", { root: target.project }),
        deps.call("git.log", { root: target.project, path: target.path, limit: 30 }),
      ]);
      if (destroyed) return;
      branches = refs.branches;
      commits = log;
      drawBases();
    } catch {
      // The diff itself shows why Git does not answer.
    }
  }

  function close(): void {
    diff?.destroy();
    diff = undefined;
    body.replaceChildren();
    setBanners(banners, [], () => {});
    drawCounts();
  }

  function message(text: string, retry?: () => void): void {
    close();
    const box = doc.createElement("div");
    box.className = "ex-center";
    render(box, html`<p>${text}</p>${retry ? html`<button type="button" class="nc-btn" data-size="sm">${S.retry}</button>` : ""}`);
    box.querySelector("button")?.addEventListener("click", () => retry!());
    body.append(box);
  }

  function show(sides: DiffSides): void {
    if ("message" in sides) return message(sides.message);
    const language = resolveLanguage(languageFor(baseName(target.path), deps.setting<Association[] | undefined>("explorer.fileAssociations"), sides.after));
    if (diff) {
      diff.setTexts(sides.before, sides.after);
      diff.setLanguage(language);
    } else {
      body.replaceChildren();
      const el = doc.createElement("div");
      el.className = "ex-diff-cm";
      body.append(el);
      diff = createDiff(el, { before: sides.before, after: sides.after, language, mode, wholeFile, wrap, ignoreWhitespace, onStats: () => queueMicrotask(drawCounts) });
    }
    setBanners(banners, [sides.truncated && { key: "truncated", tone: "warn", title: S.truncated }], () => {});
    drawCounts();
  }

  async function load(): Promise<void> {
    const at = ++generation;
    stale = false;
    try {
      const sides = await loadSides(deps.call, route, base);
      if (!destroyed && at === generation) show(sides);
    } catch (e) {
      if (!destroyed && at === generation) message((e as Error).message, () => void reload());
    }
  }

  function reload(): Promise<void> {
    void loadBases();
    return load();
  }

  const step = (dir: 1 | -1) => {
    if (dir === 1) diff?.next();
    else diff?.prev();
    drawCounts();
  };

  root.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("button[data-act]")?.dataset.act;
    if (act === "prev") step(-1);
    else if (act === "next") step(1);
    else if (act === "open") workspace.openFile(target, { line: diff?.cursorLine() ?? 1 });
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "F7" || e.defaultPrevented) return;
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  });
  root.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input === (select as unknown)) {
      base = select!.value;
      close();
      void load();
      return;
    }
    const opt = input.dataset.opt;
    if (opt === "whole") diff?.setWholeFile((wholeFile = input.checked));
    else if (opt === "wrap") diff?.setWrap((wrap = input.checked));
    else if (opt === "space") diff?.setIgnoreWhitespace((ignoreWhitespace = input.checked));
    else if (input.type === "radio") diff?.setMode((mode = input.value as DiffMode));
    drawCounts();
  });

  const off = changes.on((event) => {
    const hit = watched.some((ref) => ref.project === event.project && (route.kind === "changes" || event.reload || event.changes.some((c) => c.path === ref.path || c.from === ref.path)));
    if (!hit) return;
    if (visible) void reload();
    else stale = true;
  });

  body.append(Object.assign(doc.createElement("p"), { className: "ex-center", textContent: S.loading }));
  drawBases();
  drawCounts();
  void reload();

  return {
    shown(next) {
      visible = next;
      if (!next) return;
      // Another diff tab may have changed the shared toggle.
      checked("space", ignoreWhitespace);
      diff?.setIgnoreWhitespace(ignoreWhitespace);
      drawCounts();
      if (stale) void reload();
    },
    focus() {
      const content = [...body.querySelectorAll<HTMLElement>(".cm-content")].at(-1);
      (content ?? select ?? $<HTMLButtonElement>('[data-act="open"]')).focus();
    },
    destroy() {
      destroyed = true;
      off();
      diff?.destroy();
      root.remove();
    },
  };
}
