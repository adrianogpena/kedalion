import { setting } from "../../../../ui/src/core/config";
import { ask } from "../../../../ui/src/core/services";
import { loadUiState, saveUiState } from "../../../../ui/src/core/ui-state";
import { calendarMiscStrings as S } from "../../strings/calendar-misc";
import type { PanelRenderer } from "../../types";
import { str } from "./cfg";
import { button, h, hint } from "./dom";

const UI_KEY = "kedalion.dashboard.ui";
const AUTO = "auto";
const CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export interface SpellIssue {
  kind: string;
  offset: number;
  text: string;
  fix: string;
  alternatives: string[];
  reason: string;
}

export interface Language {
  value: string;
  label: string;
}

/** Auto, English, then the `code | label` lines of the config (invalid and duplicate codes skipped, max 30). */
export function languageOptions(lines: string): Language[] {
  const out: Language[] = [
    { value: AUTO, label: S.spellAuto },
    { value: "en-US", label: S.spellEnglish },
  ];
  let extra = 0;
  for (const raw of lines.split(/\r?\n/)) {
    const bar = raw.indexOf("|");
    if (bar < 0) continue;
    const code = raw.slice(0, bar).trim();
    const label = raw.slice(bar + 1).trim();
    if (!CODE.test(code) || !label || out.some((l) => l.value === code) || extra >= 30) continue;
    out.push({ value: code, label });
    extra++;
  }
  return out;
}

/** Applies fixes to `text`: later offsets shift, overlapping issues are dropped; "all" runs right to left. */
export function applyFixes(text: string, issues: readonly SpellIssue[]): string {
  const list = [...issues].sort((a, b) => b.offset - a.offset);
  let out = text;
  let lastStart = Infinity;
  for (const x of list) {
    if (x.offset + x.text.length > lastStart || !x.fix) continue;
    out = out.slice(0, x.offset) + x.fix + out.slice(x.offset + x.text.length);
    lastStart = x.offset;
  }
  return out;
}

const isIssue = (v: unknown): v is SpellIssue => typeof v === "object" && v !== null && typeof (v as SpellIssue).offset === "number" && typeof (v as SpellIssue).text === "string";

function patchUi(patch: Record<string, unknown>): void {
  void loadUiState<Record<string, unknown>>(UI_KEY)
    .then((cur) => saveUiState(UI_KEY, { ...(cur ?? {}), ...patch }))
    .catch(() => {});
}

function server(): string {
  try {
    return String(setting<unknown>("dashboard.spellcheck.server") ?? "").trim();
  } catch {
    return "";
  }
}

export const spellcheck: PanelRenderer = {
  kind: "spellcheck",
  mount(body, ctx) {
    const srv = server();
    if (!srv) {
      body.replaceChildren(hint(S.spellNoServer, S.spellNoServerHint));
      return { update() {}, destroy: () => body.replaceChildren() };
    }
    const langs = languageOptions(str(ctx.config, "languages"));
    const select = h("select", { class: "nc-input", "aria-label": S.spellLanguage }, ...langs.map((l) => h("option", { value: l.value }, l.label)));
    const area = h("textarea", { class: "nc-input cm-edit", maxlength: 6000, "aria-label": S.spellText, spellcheck: "false" });
    const results = h("div", { class: "cm-spell" }, h("span", { class: "cm-faint" }, S.spellNotChecked));
    const fixAll = button(S.spellFixAll, () => apply(issues));
    fixAll.hidden = true;
    let issues: SpellIssue[] = [];
    let confirmed: string | undefined;
    let dead = false;

    void loadUiState<Record<string, unknown>>(UI_KEY)
      .then((ui) => {
        if (dead) return;
        if (typeof ui?.spellLanguage === "string" && langs.some((l) => l.value === ui.spellLanguage)) select.value = ui.spellLanguage;
        if (typeof ui?.spellConfirmed === "string") confirmed = ui.spellConfirmed;
      })
      .catch(() => {});
    select.addEventListener("change", () => patchUi({ spellLanguage: select.value }));

    const showIssues = (): void => {
      fixAll.hidden = issues.length === 0;
      results.replaceChildren(
        ...(issues.length
          ? issues.map((x, i) =>
              h(
                "div",
                { class: "cm-row cm-issue", "data-issue": i },
                h("span", { class: "cm-chip", "data-t": x.kind === "spelling" ? "crit" : "warn" }, x.kind),
                h(
                  "div",
                  { class: "cm-main" },
                  h("b", {}, `${x.text} → ${x.fix}`),
                  h("small", { class: "cm-muted" }, x.reason + (x.alternatives.length ? ` · ${x.alternatives.join(", ")}` : "")),
                ),
                button(S.spellApply, () => apply([x])),
              ),
            )
          : [h("span", { class: "cm-ok" }, S.spellNone)]),
      );
    };

    const check = async (): Promise<void> => {
      const reply = (await ctx.act("check", { text: area.value.slice(0, 6000), language: select.value })) as { issues?: unknown };
      issues = Array.isArray(reply?.issues) ? reply.issues.filter(isIssue) : [];
      showIssues();
    };

    function apply(list: readonly SpellIssue[]): void {
      area.value = applyFixes(area.value, list);
      void check().catch(() => {});
    }

    const start = async (): Promise<void> => {
      if (confirmed !== srv) {
        const r = await ask.confirm({ title: S.spellConfirmTitle, message: S.spellConfirmBody(srv), ok: S.spellConfirmOk });
        if (!r.ok) return;
        confirmed = srv;
        patchUi({ spellConfirmed: srv });
      }
      await check();
    };

    body.replaceChildren(
      h("div", { class: "cm-toolbar" }, select, button(S.spellCheck, () => void start().catch(() => {}), { primary: true }), fixAll, h("span", { class: "cm-end cm-faint" }, srv.replace(/^https?:\/\//, ""))),
      h("div", { class: "cm-formbody" }, area, results),
    );
    return {
      update() {},
      destroy() {
        dead = true;
        body.replaceChildren();
      },
    };
  },
};
