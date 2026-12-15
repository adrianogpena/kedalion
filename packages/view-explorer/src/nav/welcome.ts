/** The Welcome tab (explorer.md L195, L348-351): key hints, unopened recovered drafts, recent files and projects. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import type { JournalEntry } from "../../../contract/src/explorer";
import { effect } from "../../../ui/src/core/signal";
import { baseName } from "../actions/paths";
import { activate, addTab, closeTab, newTab } from "../model/layout";
import { utf8Size } from "../model/save-text";
import type { TabView } from "../panes";
import { explorerNavStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef, Route } from "../types";
import { rootName, TICKETS_ROOT } from "./path-bar";
import type { Recent } from "./recent";
import "./nav.css";

const RECENT_SHOWN = 10;

export interface WelcomeOptions {
  recent: Recent;
  /** A project was picked: show it in the tree. */
  reveal(ref: FileRef): void;
  addProject(): void;
}

/** `PanesOptions.content` for the route `welcome`. */
export function mountWelcome(state: ExplorerState, host: HTMLElement, tabId: string, opts: WelcomeOptions): TabView {
  const { workspace, buffers, projects, deps } = state;
  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "ex-welcome";
  host.append(root);

  const place = (project: string, path: string) => (project === TICKETS_ROOT ? path : `${rootName(state, project)}/${path}`);
  const nameOf = (row: JournalEntry) =>
    row.project === undefined || row.path === undefined
      ? S.untitled(row.untitled?.target && baseName(row.untitled.target))
      : place(row.project, row.path);
  const rowOf = (id: string) => buffers.recovered.get().find((r) => r.tabId === id);

  const button = (act: string, id: string, label: string, primary = false) =>
    html`<button type="button" class="nc-btn" data-size="sm" data-variant="${primary ? "primary" : ""}" data-act="${act}" data-key="${id}">${label}</button>`;
  const link = (act: string, key: string, name: string, detail: string) =>
    html`<li data-id="${key}"><button type="button" class="ex-wl-link" data-act="${act}" data-key="${key}"><b>${name}</b><small>${detail}</small></button></li>`;

  function draw(): void {
    const rows = buffers.recovered.get();
    const listed = projects.list.get();
    const known = new Set([...listed.map((p) => p.id), TICKETS_ROOT]);
    const recent = opts.recent.list.get().filter((r) => known.has(r.project)).slice(0, RECENT_SHOWN);
    render(
      root,
      html`<h2>${S.heading}</h2>
        <p class="ex-wl-dim">${S.intro}</p>
        ${
          rows.length
            ? html`<section data-id="recovered"><h3>${S.recovered}</h3><ul class="ex-wl-list">${rows.map(
                (row) => html`<li class="ex-wl-row" data-id="${row.tabId}">
                  <div><b>${nameOf(row)}</b><small>${S.saved(utf8Size(row.draft), new Date(row.savedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }))}</small></div>
                  ${button("open", row.tabId, S.open, true)}${button("discard", row.tabId, S.discard)}
                </li>`,
              )}</ul></section>`
            : ""
        }
        ${
          recent.length
            ? html`<section data-id="recent"><h3>${S.recent}</h3><ul class="ex-wl-list">${recent.map((r) =>
                link("recent", `${r.project}:${r.path}`, baseName(r.path), place(r.project, r.path)),
              )}</ul></section>`
            : ""
        }
        <section data-id="projects"><h3>${S.projects}</h3>
          ${listed.length ? html`<ul class="ex-wl-list">${listed.map((p) => link("project", p.id, p.name, p.path))}</ul>` : ""}
          <div>${button("add", "", S.addProject)}</div>
        </section>
        <ul class="ex-wl-keys">${S.hints.map(
          ([label, keys]) => html`<li>${label} ${keys.split(" ").map((chord) => html`<span>${chord.split("+").map((k, i) => html`${i ? "+" : ""}<kbd>${k}</kbd>`)}</span>`)}</li>`,
        )}</ul>`,
    );
  }

  /** A new tab, so Welcome stays while other drafts wait; with the last one it takes Welcome's place. */
  function openRecovered(row: JournalEntry): void {
    const file = row.project !== undefined && row.path !== undefined;
    const route: Route = file
      ? { kind: "file", project: row.project!, path: row.path! }
      : { kind: "untitled", lang: row.untitled?.lang ?? "text", ...(row.untitled?.target === undefined ? {} : { target: row.untitled.target }) };
    const open = workspace.layout
      .get()
      .panes.flatMap((pane) => pane.tabs.map((tab) => ({ pane, tab })))
      .find(({ tab }) => file && tab.route.kind === "file" && tab.route.project === row.project && tab.route.path === row.path);
    const tab = open?.tab ?? newTab(route);
    const last = buffers.recovered.get().length === 1;
    // Before the layout changes: the new tab's view must find the recovered buffer.
    buffers.restore(row, tab.id);
    workspace.update((l) => {
      const next = open ? activate(l, open.pane.id, tab.id) : addTab(l, tab);
      return last ? closeTab(next, tabId, () => tab) : next;
    });
  }

  async function discard(row: JournalEntry): Promise<void> {
    const answer = await deps.ask.confirm({ title: S.discardTitle, message: S.discardMessage(nameOf(row)), ok: S.discard, danger: true });
    if (answer.ok && rowOf(row.tabId)) await buffers.discardRecovered(row.tabId);
  }

  root.addEventListener("click", (e) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-act]");
    if (!el) return;
    const { act, key = "" } = el.dataset;
    if (act === "add") return opts.addProject();
    if (act === "project") return opts.reveal({ project: key, path: "" });
    if (act === "recent") {
      const ref = opts.recent.list.get().find((r) => `${r.project}:${r.path}` === key);
      // Welcome stays while drafts wait.
      if (ref && buffers.recovered.get().length) {
        const same = workspace.layout.get().panes.some((p) => p.tabs.some((t) => t.route.kind === "file" && t.route.project === ref.project && t.route.path === ref.path));
        if (!same) return workspace.update((l) => addTab(l, newTab<Route>({ kind: "file", ...ref })));
      }
      if (ref) workspace.openFile(ref);
      return;
    }
    const row = rowOf(key);
    if (!row) return;
    if (act === "open") openRecovered(row);
    else void discard(row);
  });

  const off = effect(draw);

  return {
    focus: () => root.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }),
    update: (tab) => tab.route.kind === "welcome",
    destroy() {
      off();
      root.remove();
    },
  };
}
