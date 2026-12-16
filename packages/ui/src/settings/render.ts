import { html, raw } from "@kedalion/nocturne/escaping.js";
import { uiSettingsStrings as S } from "@kedalion/strings";
import {
  draftOf,
  formatArgs,
  formatDefault,
  isModified,
  rangeText,
  type Rec,
  type Row,
} from "./model";
import type { ApprovalItem, Getter } from "./row-extras";

export type RenderState = {
  get: Getter;
  value(row: Row): unknown;
  drafts: Map<string, unknown[]>;
  problems: Map<string, string>;
  approvals: ApprovalItem[];
  running: Map<string, unknown>;
};

type Html = ReturnType<typeof html>;

const icon = (name: string): Html => raw(`<svg class="nc-icon" aria-hidden="true"><use href="#i-${name}"/></svg>`);
const attr = (cond: boolean, a: string): Html | "" => (cond ? raw(a) : "");
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function optionLabel(row: Row, o: string): string {
  return row.extra.optionLabels?.[o] ?? cap(o);
}

function blockedReason(row: Row, o: string, st: RenderState): string {
  return row.extra.blocked?.(o, st.get) ?? "";
}

function selectHtml(row: Row, value: unknown, st: RenderState): Html {
  const opts = row.options.map((o) => {
    const why = blockedReason(row, o, st);
    return html`<option value="${o}" title="${why}" ${attr(String(value) === o, "selected")} ${attr(why !== "", "disabled")}>${optionLabel(row, o)}</option>`;
  });
  return html`<span class="nc-input-wrap" data-end><select class="nc-input" id="in-${row.id}" data-k="${row.id}" aria-label="${row.label}">${opts}</select>${icon("chevron-down")}</span>`;
}

function segmentedHtml(row: Row, value: unknown, st: RenderState): Html {
  const anyBlocked = row.options.some((o) => blockedReason(row, o, st) !== "");
  const opts = row.options.map((o) => {
    const why = blockedReason(row, o, st);
    return html`<label title="${why}"><input type="radio" name="${row.id}" data-k="${row.id}" data-v="${o}" value="${o}" ${attr(String(value) === o, "checked")} ${attr(why !== "", "disabled")}>${optionLabel(row, o)}</label>`;
  });
  return html`<fieldset class="nc-seg" role="radiogroup" aria-label="${row.label}" ${attr(anyBlocked, 'data-blocked="true"')} style="margin:0;padding:2px">${opts}</fieldset>`;
}

function draftHtml(row: Row, st: RenderState): Html {
  const base = draftOf(row, st.value(row));
  const cur = st.drafts.get(row.id) ?? base;
  const dirty = JSON.stringify(cur) !== JSON.stringify(base);
  const err = st.problems.get(row.id) ?? "";
  const kind = row.kind === "records" ? "records" : row.kind;
  const heads =
    row.kind === "list"
      ? []
      : row.kind === "map"
        ? [row.extra.keyLabel ?? S.keyPlaceholder, row.extra.valueLabel ?? S.valuePlaceholder]
        : row.columns.map((c) => c.label);
  const cols = heads.length || 1;
  const rows = cur.map((item, i) => {
    let cells: Html[];
    if (row.kind === "list") {
      cells = [
        html`<input class="nc-input" data-dr="${row.id}" data-i="${i}" value="${String(item)}" placeholder="${row.extra.placeholder ?? ""}" aria-label="${S.itemLabel(row.label, i + 1)}" spellcheck="false">`,
      ];
    } else if (row.kind === "map") {
      const pair = item as [string, string];
      cells = [
        html`<input class="nc-input" data-dr="${row.id}" data-i="${i}" data-c="0" value="${pair[0]}" placeholder="${heads[0] ?? ""}" aria-label="${S.itemLabel(heads[0] ?? "", i + 1)}" spellcheck="false">`,
        html`<input class="nc-input" data-dr="${row.id}" data-i="${i}" data-c="1" value="${pair[1]}" placeholder="${heads[1] ?? ""}" aria-label="${S.itemLabel(heads[1] ?? "", i + 1)}" spellcheck="false">`,
      ];
    } else {
      const rec = item as Rec;
      cells = row.columns.map(
        (c) =>
          html`<input class="nc-input" data-dr="${row.id}" data-i="${i}" data-c="${c.key}" value="${String(rec[c.key] ?? "")}" placeholder="${c.label}" aria-label="${S.itemLabel(c.label, i + 1)}" spellcheck="false">`,
      );
    }
    return html`<div class="nc-draft-row" role="group" aria-label="${S.itemLabel(row.label, i + 1)}" style="--cols:${cols}">${cells}<button class="nc-btn" data-icon data-variant="quiet" type="button" data-act="dr-rm" data-arg="${row.id}" data-i="${i}" aria-label="${S.remove(i + 1)}">${icon("trash")}</button></div>`;
  });
  const head =
    heads.length > 1 && cur.length > 0
      ? html`<div class="nc-draft-head" style="--cols:${heads.length}" aria-hidden="true">${heads.map((h) => html`<span>${h}</span>`)}<span></span></div>`
      : "";
  return html`<div class="nc-draft nc-cq" data-kind="${kind}" data-draft="${row.id}" role="group" aria-label="${row.label}"><div class="nc-draft-rows">${cur.length > 0 ? html`${head}${rows}` : html`<p class="nc-draft-empty">${S.draftEmpty}</p>`}</div><small class="nc-draft-msg" role="alert">${err}</small><div class="nc-row"><button class="nc-btn" data-size="sm" type="button" data-act="dr-add" data-arg="${row.id}">${icon("plus")} ${S.add}</button><button class="nc-btn nc-push" data-size="sm" type="button" data-act="dr-cancel" data-arg="${row.id}" ${attr(!dirty, "disabled")}>${S.cancel}</button><button class="nc-btn" data-size="sm" data-variant="primary" type="button" data-act="dr-save" data-arg="${row.id}" ${attr(!dirty, "disabled")}>${S.save}</button></div></div>`;
}

function controlHtml(row: Row, st: RenderState): Html {
  const v = st.value(row);
  switch (row.kind) {
    case "switch":
      return html`<input type="checkbox" role="switch" class="nc-setrow-ctl" id="in-${row.id}" data-k="${row.id}" aria-describedby="d-${row.id}" ${attr(v === true, "checked")}>`;
    case "number":
      return html`<input class="nc-input" type="number" id="in-${row.id}" data-k="${row.id}" ${row.min !== undefined ? html`min="${row.min}"` : ""} ${row.max !== undefined ? html`max="${row.max}"` : ""} step="${row.extra.step ?? 1}" value="${String(v ?? "")}" aria-label="${row.label}">`;
    case "select":
      return selectHtml(row, v, st);
    case "segmented":
      return segmentedHtml(row, v, st);
    case "args":
      return html`<input class="nc-input" type="text" id="in-${row.id}" data-k="${row.id}" data-text data-orig="${formatArgs(v)}" value="${formatArgs(v)}" placeholder="${row.extra.placeholder ?? ""}" spellcheck="false" aria-label="${row.label}">`;
    case "list":
    case "map":
    case "records":
      return draftHtml(row, st);
    case "custom":
      return html`<div data-custom="${row.id}"></div>`;
    default:
      return html`<input class="nc-input" type="text" id="in-${row.id}" data-k="${row.id}" data-text data-orig="${String(v ?? "")}" value="${String(v ?? "")}" placeholder="${row.extra.placeholder ?? ""}" spellcheck="false" aria-label="${row.label}">`;
  }
}

export function rowHtml(row: Row, st: RenderState): Html {
  const value = st.value(row);
  const modified = isModified(row, value);
  const problem = st.problems.get(row.id) ?? "";
  const draftKind = row.kind === "list" || row.kind === "map" || row.kind === "records";
  const chips: Html[] = [];
  if (row.field.needsRestart && st.running.has(row.id) && JSON.stringify(st.running.get(row.id)) !== JSON.stringify(value)) {
    chips.push(html`<span class="nc-badge nc-tone-warn">${S.restartToApply}</span>`);
  }
  if (row.extra.overridden?.(value)) chips.push(html`<span class="nc-badge nc-tone-info">${S.overriddenAtStart}</span>`);
  const def = draftKind || row.kind === "custom" ? "" : ` · ${S.defaultValue(formatDefault(row))}`;
  const range = rangeText(row);
  const extra: Html[] = [];
  if (problem && !draftKind) extra.push(html`<span class="nc-set-err st-err" role="alert">${problem}</span>`);
  const pending = row.extra.approval ? st.approvals.filter((a) => row.extra.approval?.(a, value)) : [];
  if (pending.length > 0) {
    const names = pending.map((a) => a.entry).filter((e): e is string => !!e);
    extra.push(
      html`<span class="nc-badge nc-tone-warn">${S.notApproved}</span><span>${names.length > 0 ? names.join(", ") : S.notApprovedHint}</span><button class="nc-btn" data-size="sm" type="button" data-act="allow" data-arg="${row.id}">${S.allow}</button>`,
    );
  }
  const wide = draftKind;
  const control =
    row.kind === "switch"
      ? controlHtml(row, st)
      : html`<div class="nc-setrow-ctl st-ctl">${controlHtml(row, st)}</div>`;
  return html`<div class="nc-setrow" id="set-${row.id}" data-id="${row.id}" ${attr(modified, "data-modified")} ${attr(wide, "data-wide")}>
    <div class="st-namebar"><label class="nc-setrow-name" for="in-${row.id}">${row.label}</label>${chips.length > 0 ? html`<span class="st-chips">${chips}</span>` : ""}</div><small class="nc-setrow-note" id="d-${row.id}">${row.description}<span class="st-id">${row.id}${row.extra.alsoIds?.length ? `, ${row.extra.alsoIds.join(", ")}` : ""}${def}${range ? ` · ${range}` : ""}</span></small>
    ${control}
    ${modified ? html`<button class="nc-btn nc-setrow-reset" data-icon data-variant="quiet" data-size="sm" type="button" data-act="reset" data-arg="${row.id}" title="${S.reset}" aria-label="${S.resetNamed(row.label)}">${icon("undo")}</button>` : ""}
    <div class="nc-setrow-extra">${extra}</div></div>`;
}

export { icon };
