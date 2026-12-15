/** The element of one pane: the tab strip with its buttons, the header slot and the body. */
import { html } from "@kedalion/nocturne/escaping.js";
import { renderTabs, wireTabs } from "@kedalion/nocturne/tab-strip.js";
import type { GitTone } from "../model/git-marks";
import { explorerPanesStrings as S } from "@kedalion/strings";
import type { Pane, Route } from "../types";
import type { TabLabel } from "./titles";

export interface PaneHooks {
  /** The pointer or the keyboard went into the pane. */
  entered(): void;
  select(tabId: string): void;
  /** A tab was clicked: the keyboard goes on in its content. */
  clicked(): void;
  close(tabId: string): void;
  pin(tabId: string): void;
  menu(tabId: string, x: number, y: number): void;
  create(): void;
  split(): void;
  maximize(): void;
  more(x: number, y: number): void;
}

export interface PaneView {
  el: HTMLElement;
  /** The tablist. */
  list: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
  drawStrip(pane: Pane<Route>, labels: Map<string, TabLabel>, toneOf: (tabId: string) => GitTone | undefined): void;
  setState(state: { focused: boolean; maximized: boolean; hasMenu: boolean }): void;
  /** Puts the keyboard on the selected tab. */
  focusTab(): void;
}

const button = (act: string, icon: string, label: string) =>
  html`<button type="button" class="nc-btn" data-variant="quiet" data-size="sm" data-icon data-act="${act}" aria-label="${label}" title="${label}"><svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg></button>`;

export function createPaneView(doc: Document, id: string, hooks: PaneHooks): PaneView {
  const el = doc.createElement("section");
  el.className = "ex-pane";
  el.dataset.pane = id;
  const bodyId = `ex-body-${id}`;
  el.innerHTML = String(html`
    <div class="nc-tabstrip ex-strip">
      <div class="nc-tabstrip-list nc-ring-inset" role="tablist" aria-label="${S.tabs}"></div>
      ${button("new", "plus", S.newTab)}
      <div class="ex-tabend">${button("split", "split-right", S.splitRight)}${button("max", "maximize", S.maximize)}${button("more", "more", S.more)}</div>
    </div>
    <div class="ex-pane-head"></div>
    <div class="ex-tabbody" role="tabpanel" id="${bodyId}"></div>`);
  const $ = (selector: string) => el.querySelector<HTMLElement>(selector)!;
  const list = $('[role="tablist"]');
  const body = $(".ex-tabbody");
  const max = $('[data-act="max"]');
  const more = $('[data-act="more"]');
  const tabOf = (e: Event) => (e.target as Element).closest<HTMLElement>('[role="tab"]');
  const below = (at: HTMLElement): [number, number] => {
    const r = at.getBoundingClientRect();
    return [r.left, r.bottom];
  };

  for (const type of ["pointerdown", "focusin"]) el.addEventListener(type, hooks.entered, true);
  wireTabs(list, {
    onSelect: hooks.select,
    onClose: (ids: string[]) => ids.forEach(hooks.close),
    onMenu: (tab: HTMLElement, tabId: string) => hooks.menu(tabId, ...below(tab)),
  });
  list.addEventListener("click", (e) => {
    // `detail` is 0 for a click made by the keyboard, which stays on the tab.
    if (e.detail > 0 && tabOf(e) && !(e.target as Element).closest("[data-close]")) hooks.clicked();
  });
  list.addEventListener("dblclick", (e) => {
    const tab = tabOf(e);
    if (tab && !(e.target as Element).closest("[data-close]")) hooks.pin(tab.dataset.id!);
  });
  $('[data-act="new"]').addEventListener("click", hooks.create);
  $('[data-act="split"]').addEventListener("click", hooks.split);
  max.addEventListener("click", hooks.maximize);
  more.addEventListener("click", () => hooks.more(...below(more)));

  return {
    el,
    list,
    header: $(".ex-pane-head"),
    body,
    drawStrip(pane, labels, toneOf) {
      renderTabs(list, {
        tabs: pane.tabs.map((t) => ({ id: t.id, title: labels.get(t.id)!.title, icon: labels.get(t.id)!.icon, dirty: t.dirty, preview: t.preview })),
        active: pane.active,
        panelId: bodyId,
      });
      // After each render: it drops the attributes it does not know.
      for (const tab of list.querySelectorAll<HTMLElement>('[role="tab"]')) {
        const tabId = tab.dataset.id!;
        const tone = toneOf(tabId);
        tab.title = labels.get(tabId)!.tip;
        if (tone) tab.dataset.git = tone;
        else delete tab.dataset.git;
      }
      body.setAttribute("aria-labelledby", `tab-${pane.active}`);
    },
    setState({ focused, maximized, hasMenu }) {
      el.toggleAttribute("data-focused", focused);
      max.setAttribute("aria-pressed", String(maximized));
      more.hidden = !hasMenu;
    },
    focusTab: () => list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true }),
  };
}
