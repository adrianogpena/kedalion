import { html } from "@kedalion/nocturne/escaping.js";
import { registerSettingsPage, settingsPages } from "../core/registry";
import { settingsDataStrings as D } from "../strings/settings-data";
import { connectionCalls, mountConnections, type ConnectionCalls } from "./connections";
import { environmentCalls, mountEnvironments, type EnvironmentCalls } from "./environments";
import { mountProjectDefaults } from "./project-defaults";

export const DATA_PAGE = "data";
export const CONNECTIONS_PAGE = "data.connections";
export const ENVIRONMENTS_PAGE = "data.environments";
export const DEFAULTS_PAGE = "data.defaults";

/** The Data overview: one row per child page, with what it holds where that is known. */
export function mountData(
  host: HTMLElement,
  calls: Pick<ConnectionCalls, "list"> = connectionCalls,
  envs: Pick<EnvironmentCalls, "list"> = environmentCalls,
): () => void {
  let dead = false;
  const notes = new Map<string, string>([[DEFAULTS_PAGE, D.defaults.intro]]);
  const root = document.createElement("div");
  host.append(root);

  const draw = (): void => {
    if (dead) return;
    const children = settingsPages.get().filter((p) => p.parent === DATA_PAGE);
    root.innerHTML = String(html`<p class="st-intro">${D.intro}</p><div class="sp-list">${children.map(
      (p) =>
        html`<div class="sp-line"><div><b>${p.title}</b><span class="sp-muted">${notes.get(p.id) ?? ""}</span></div><div class="sp-actions"><button class="nc-btn" data-size="sm" type="button" data-act="goto" data-arg="${p.id}">${D.open}</button></div></div>`,
    )}</div>`);
  };

  const off = settingsPages.subscribe(draw);
  draw();
  const count = (page: string, list: () => Promise<unknown[]>): void =>
    void list().then(
      (all) => {
        notes.set(page, D.saved(all.length));
        draw();
      },
      () => {},
    );
  count(CONNECTIONS_PAGE, () => calls.list());
  count(ENVIRONMENTS_PAGE, () => envs.list());

  return () => {
    dead = true;
    off();
    root.remove();
  };
}

/** Registers the Data page and its child pages; returns the cleanup. */
export function registerDataPages(): () => void {
  const offs = [
    registerSettingsPage({ id: DATA_PAGE, title: D.title, mount: (el) => mountData(el) }),
    registerSettingsPage({ id: CONNECTIONS_PAGE, title: D.connections.title, parent: DATA_PAGE, mount: (el) => mountConnections(el) }),
    registerSettingsPage({ id: ENVIRONMENTS_PAGE, title: D.environments.title, parent: DATA_PAGE, mount: (el) => mountEnvironments(el) }),
    registerSettingsPage({ id: DEFAULTS_PAGE, title: D.defaults.title, parent: DATA_PAGE, mount: (el) => mountProjectDefaults(el) }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
