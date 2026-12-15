import { html, raw } from "@kedalion/nocturne/escaping.js";
import type { CustomContext, RowExtra } from "../../../ui/src/settings/row-extras";
import { dashboardSettingsStrings as S } from "@kedalion/strings";

const RULES = ["openPr", "readyToMerge", "merged"] as const;
export type AutoMoveRule = (typeof RULES)[number];
export type AutoMove = Record<AutoMoveRule, string>;

export const AUTO_MOVE_KEY = "dashboard.tickets.autoMoveColumns";
export const COLUMNS_KEY = "dashboard.tickets.columns";

/** Board column names; a list of strings only. */
export function columnsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function autoMoveOf(value: unknown): AutoMove {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const s = (k: string): string => (typeof v[k] === "string" ? (v[k] as string) : "");
  return { openPr: s("openPr"), readyToMerge: s("readyToMerge"), merged: s("merged") };
}

/** Three column selects (one per rule); saves the whole object on change. */
export function autoMoveControl(host: HTMLElement, ctx: CustomContext): void {
  const cols = columnsOf(ctx.get(COLUMNS_KEY));
  const cur = autoMoveOf(ctx.value);
  host.innerHTML = String(
    html`<div class="ds-automove">${RULES.map(
      (r) =>
        html`<div class="nc-field"><label for="ds-am-${r}">${S.autoMoveRules[r]}</label><span class="nc-input-wrap" data-end><select class="nc-input" id="ds-am-${r}" data-rule="${r}"><option value="" ${cur[r] === "" ? raw("selected") : ""}>${S.autoMoveOff}</option>${cols.map((c) => html`<option value="${c}" ${cur[r] === c ? raw("selected") : ""}>${c}</option>`)}</select><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span>${cur[r] !== "" && !cols.includes(cur[r]) ? html`<span class="ds-warn">${S.autoMoveNotColumn}</span>` : ""}</div>`,
    )}</div>`,
  );
  host.addEventListener("change", (e) => {
    const t = e.target as HTMLSelectElement;
    const rule = t.dataset.rule as AutoMoveRule | undefined;
    if (!rule) return;
    void ctx.save({ ...autoMoveOf(ctx.get(AUTO_MOVE_KEY)), [rule]: t.value });
  });
}

/** Row metadata of every `dashboard.*` setting. */
export function dashboardExtras(): Record<string, RowExtra> {
  const D = S.desc;
  const G = S.groups;
  const P = "dashboard";
  return {
    "dashboard.github.botLogin": { page: P, group: G.github, kind: "text", description: D.botLogin, placeholder: S.placeholders.botLogin },
    "dashboard.github.rcMarker": { page: P, group: G.github, kind: "text", description: D.rcMarker },
    "dashboard.github.keepApprovalsRepos": {
      page: P,
      group: G.github,
      kind: "list",
      description: D.keepApprovalsRepos,
      placeholder: S.placeholders.repo,
    },
    "dashboard.github.policyCheckPattern": { page: P, group: G.github, kind: "text", description: D.policyCheckPattern },
    "dashboard.tickets.columns": {
      page: P,
      group: G.tickets,
      kind: "list",
      description: D.columns,
      placeholder: S.placeholders.column,
      min: 2,
      max: 12,
    },
    [AUTO_MOVE_KEY]: { page: P, group: G.tickets, kind: "custom", description: D.autoMoveColumns, custom: autoMoveControl },
    "dashboard.tickets.jiraStatusMap": {
      page: P,
      group: G.tickets,
      kind: "map",
      description: D.jiraStatusMap,
      keyLabel: S.keyLabels.jiraStatus,
      valueLabel: S.keyLabels.column,
      placeholder: S.placeholders.jiraStatus,
    },
    "dashboard.tickets.referencePattern": { page: P, group: G.tickets, kind: "text", description: D.referencePattern },
    "dashboard.tickets.referenceLabel": { page: P, group: G.tickets, kind: "text", description: D.referenceLabel },
    "dashboard.endpoints.weatherGeocode": { page: P, group: G.endpoints, kind: "text", description: D.weatherGeocode },
    "dashboard.endpoints.weatherForecast": { page: P, group: G.endpoints, kind: "text", description: D.weatherForecast },
    "dashboard.endpoints.fxDaily": { page: P, group: G.endpoints, kind: "text", description: D.fxDaily },
    "dashboard.endpoints.fxLive": { page: P, group: G.endpoints, kind: "text", description: D.fxLive },
    "dashboard.spellcheck.server": { page: P, group: G.spellcheck, kind: "text", description: D.spellcheckServer },
  };
}
