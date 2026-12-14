import { html } from "@kedalion/nocturne/escaping.js";
import { registerSettingsPage, settingsPages } from "../core/registry";
import { registerRowExtras, type RowExtra } from "../settings/row-extras";
import { settingsDataStrings as D } from "../strings/settings-data";
import { mountBackup } from "./backup";
import { connectionCalls, mountConnections, type ConnectionCalls } from "./connections";
import { environmentCalls, mountEnvironments, type EnvironmentCalls } from "./environments";
import { mountLogs } from "./logs";
import { mountMcpStatus } from "./mcp-status";
import { mountProjectDefaults } from "./project-defaults";

export const DATA_PAGE = "data";
export const CONNECTIONS_PAGE = "data.connections";
export const ENVIRONMENTS_PAGE = "data.environments";
export const DEFAULTS_PAGE = "data.defaults";
export const SQL_PAGE = "data.sql";
export const LOGS_PAGE = "data.logs";
export const MCP_PAGE = "data.mcp";
export const BACKUP_PAGE = "data.backup";

const FORMAT_KEYS = [
  "keywordCase",
  "functionCase",
  "indent",
  "columnsPerLine",
  "caseMaxWidth",
  "caseLayout",
  "andOrPosition",
  "newlineAfterSelect",
  "singleColumnInline",
  "conditionPerLine",
  "joinConditionOnNewLine",
  "groupOrderListPerLine",
  "fromTablesPerLine",
  "setItemsPerLine",
  "spaceAroundOperators",
  "subqueryNewlineAfterParen",
  "subqueryCloseParenOnOwnLine",
  "blankLineBetweenStatements",
];

/** The `data.sql.*` rows live on the SQL page, in three groups. */
export function sqlExtras(): Record<string, RowExtra> {
  const S = D.sql;
  const out: Record<string, RowExtra> = {};
  const add = (key: string, group: string, more: RowExtra = {}): void => {
    out[`data.sql.${key}`] = { page: SQL_PAGE, group, ...more };
  };
  add("maxRows", S.runner);
  add("copyFormat", S.runner, { optionLabels: S.copyFormats });
  add("confirmDestructive", S.runner);
  add("queryTimeout", S.runner, { description: S.queryTimeoutHint });
  add("results.nullText", S.results);
  add("results.dateFormat", S.results, { description: S.dateHint });
  add("results.hideMidnight", S.results);
  add("results.timestampFormat", S.results, { description: S.dateHint });
  add("results.thousandsSeparator", S.results);
  for (const key of FORMAT_KEYS) add(`format.${key}`, S.formatter);
  return out;
}

/** The Data overview: one row per child page, with what it holds where that is known. */
export function mountData(
  host: HTMLElement,
  calls: Pick<ConnectionCalls, "list"> = connectionCalls,
  envs: Pick<EnvironmentCalls, "list"> = environmentCalls,
): () => void {
  let dead = false;
  const notes = new Map<string, string>([
    [DEFAULTS_PAGE, D.defaults.intro],
    [SQL_PAGE, D.sql.note],
    [LOGS_PAGE, D.logs.note],
    [MCP_PAGE, D.mcp.note],
    [BACKUP_PAGE, D.backup.note],
  ]);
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
    registerRowExtras(sqlExtras()),
    registerSettingsPage({ id: DATA_PAGE, title: D.title, mount: (el) => mountData(el) }),
    registerSettingsPage({ id: CONNECTIONS_PAGE, title: D.connections.title, parent: DATA_PAGE, mount: (el) => mountConnections(el) }),
    registerSettingsPage({ id: ENVIRONMENTS_PAGE, title: D.environments.title, parent: DATA_PAGE, mount: (el) => mountEnvironments(el) }),
    registerSettingsPage({ id: DEFAULTS_PAGE, title: D.defaults.title, parent: DATA_PAGE, mount: (el) => mountProjectDefaults(el) }),
    registerSettingsPage({ id: SQL_PAGE, title: D.sql.title, parent: DATA_PAGE }),
    registerSettingsPage({ id: LOGS_PAGE, title: D.logs.title, parent: DATA_PAGE, mount: (el) => mountLogs(el) }),
    registerSettingsPage({ id: MCP_PAGE, title: D.mcp.title, parent: DATA_PAGE, mount: (el) => mountMcpStatus(el) }),
    registerSettingsPage({ id: BACKUP_PAGE, title: D.backup.title, parent: DATA_PAGE, mount: (el) => mountBackup(el) }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
