/** The Steps panel of a SQL tab: Steps, Graph, Parameters and Problems. */
import { html, render } from "@kedalion/nocturne/escaping.js";
import { type SqlLintSeverity, type SqlProblem, sqlLint } from "../../../lex/src/lint";
import { type SqlParam, sqlParams } from "../../../lex/src/markers";
import { type SqlOutline, type SqlStep, sqlOutline } from "../../../lex/src/outline";
import { explorerStepsStrings as S } from "@kedalion/strings";
import { mountGraph, statementTitle } from "./graph";
import { bySeverity, lineOf, lineStarts, problemMessage, SEVERITIES, TONES, worstSeverity } from "./problems";

export type StepsTab = "steps" | "graph" | "params" | "problems";
const TABS: readonly StepsTab[] = ["steps", "graph", "params", "problems"];

export interface Analysis {
  text: string;
  outline: SqlOutline;
  problems: SqlProblem[];
  params: SqlParam[];
}

export function analyse(text: string): Analysis {
  const outline = sqlOutline(text);
  return { text, outline, problems: sqlLint(text, outline), params: sqlParams(text) };
}

/** What a tab remembers while it lives; never persisted. */
export interface StepsMemory {
  open: boolean;
  tab: StepsTab;
  filter: string;
  /** The `{n}` values, shared with the value dialog. */
  values: Record<number, string>;
  param?: number;
  hidden: Set<SqlLintSeverity>;
  inStep?: { statement: number; step: string };
}

export const stepsMemory = (): StepsMemory => ({ open: false, tab: "steps", filter: "", values: {}, hidden: new Set() });

export interface StepsPanel {
  el: HTMLElement;
  update(analysis: Analysis, cursor: number): void;
  select(tab: StepsTab): void;
}

export interface StepsOptions {
  memory: StepsMemory;
  onJump(from: number): void;
  onClose(): void;
}

const stepText = (s: SqlStep) => [s.name, ...s.reads.map((r) => `${r.name} ${r.alias ?? ""}`), ...s.joins.map((j) => `${j.target} ${j.alias ?? ""}`)].join(" ").toLowerCase();

const row = (label: string, value: unknown) => html`<div class="ex-step-row"><span class="ex-dim">${label}</span><div class="ex-step-value">${value}</div></div>`;
const codes = (items: string[]) => items.map((x) => html`<code title="${x}">${x}</code>`);
const badge = (text: string, title = "") => html`<span class="nc-badge" data-variant="quiet" title="${title}">${text}</span>`;
const empty = (title: string, hint: string) => html`<div class="ex-steps-none"><strong>${title}</strong><p class="ex-dim">${hint}</p></div>`;

export function mountSteps(doc: Document, options: StepsOptions): StepsPanel {
  const { memory } = options;
  const el = doc.createElement("div");
  el.className = "ex-steps";
  el.setAttribute("aria-label", S.steps);
  el.setAttribute("role", "region");
  el.innerHTML = `<div class="ex-steps-head"><div class="ex-steps-tabs" role="tablist"></div><span class="ex-grow"></span><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-step-act="close">${S.close}</button></div>
    <div class="ex-steps-top"></div><div class="ex-steps-list" role="tabpanel"></div><div class="ex-steps-graph" role="tabpanel"></div>`;
  const $ = (selector: string) => el.querySelector<HTMLElement>(`:scope ${selector}`)!;
  const tabs = $(".ex-steps-tabs");
  const top = $(".ex-steps-top");
  const list = $(".ex-steps-list");
  const graphHost = $(".ex-steps-graph");
  const graph = mountGraph(graphHost, (from) => options.onJump(from));

  let data: Analysis = analyse("");
  let cursor = 0;
  /** The card at the cursor, as `statement:step`. */
  let active: string | undefined;

  function activeStep(): string | undefined {
    let best: { key: string; size: number } | undefined;
    data.outline.statements.forEach((s, si) =>
      s.steps.forEach((step, i) => {
        if (cursor < step.from || cursor > step.to) return;
        if (!best || step.to - step.from < best.size) best = { key: `${si}:${i}`, size: step.to - step.from };
      }),
    );
    return best?.key;
  }

  const inStep = (si: number, step: string) => data.problems.filter((p) => p.statement === si && p.step === step).length;

  function card(step: SqlStep, si: number, i: number) {
    const found = inStep(si, step.name);
    const flags = [
      step.distinct && badge(S.distinct),
      ...step.setOps.map((op) => badge(op)),
      step.orderBy.length > 0 && badge(S.orderBy, step.orderBy.join(", ")),
      step.limit && badge(S.limit, step.limit),
      step.subqueries > 0 && badge(S.subqueries(step.subqueries)),
    ].filter(Boolean);
    return html`<div class="ex-step" data-step="${si}:${i}" data-active="${String(active === `${si}:${i}`)}">
      <div class="ex-step-head"><button type="button" class="ex-step-name" data-step-act="step" data-at="${step.nameFrom ?? step.from}">${step.name || S.main}</button>
        ${found ? html`<button type="button" class="nc-badge nc-tone-warn" title="${S.stepProblems(found)}" data-step-act="in-step" data-statement="${si}" data-name="${step.name}">${found}</button>` : ""}</div>
      ${step.reads.length ? row(S.reads, step.reads.map((r) => html`<code title="${r.alias ? `${r.name} ${r.alias}` : r.name}" data-cte="${String(r.cte)}">${r.name}</code>`)) : ""}
      ${step.joins.length ? row(S.joins, step.joins.map((j) => html`<div class="ex-step-join">${badge(j.type)}<code title="${j.target}">${j.target}</code>${j.on ? html`<code class="ex-dim" title="${j.on}">${S.on} ${j.on}</code>` : ""}</div>`)) : ""}
      ${step.optional.length ? row(S.optional, step.optional.map((n) => html`<code>{${n}}</code>`)) : ""}
      ${step.filters.length ? row(S.filters, codes(step.filters)) : ""}
      ${step.groupBy.length || step.aggregates.length ? row(S.groupBy, codes([...step.groupBy, ...step.aggregates])) : ""}
      ${step.having ? row(S.having, codes([step.having])) : ""}
      ${step.windows.length || step.dedupe ? row(S.windows, [step.dedupe ? badge(S.dedupe) : "", ...codes(step.windows)]) : ""}
      ${flags.length ? html`<div class="ex-step-flags">${flags}</div>` : ""}
      ${step.feeds.length ? row(S.feeds, step.feeds.map((name) => html`<button type="button" class="nc-chip" data-step-act="feed" data-statement="${si}" data-name="${name}">${name || S.main}</button>`)) : ""}
      ${step.kind === "cte" && !step.feeds.length ? html`<div class="ex-dim">${S.unused}</div>` : ""}
    </div>`;
  }

  function stepsView() {
    const { statements } = data.outline;
    if (!statements.length) return empty(S.empty, S.emptyHint);
    const q = memory.filter.trim().toLowerCase();
    const groups = statements
      .map((s, si) => ({ s, si, steps: s.steps.map((step, i) => ({ step, i })).filter(({ step }) => !q || stepText(step).includes(q)) }))
      .filter((g) => g.steps.length);
    if (!groups.length) return html`<p class="ex-steps-none ex-dim">${S.noMatch}</p>`;
    return html`${groups.map(
      ({ s, si, steps }) =>
        html`<section><button type="button" class="ex-step-group" data-step-act="step" data-at="${s.from}">${statementTitle(s)}</button>${steps.map(({ step, i }) => card(step, si, i))}</section>`,
    )}`;
  }

  function paramsView() {
    if (!data.params.length) return empty(S.noParams, S.noParamsHint);
    const starts = lineStarts(data.text);
    const lineText = (line: number) => data.text.slice(starts[line - 1] ?? 0, starts[line] ?? data.text.length).trim();
    return html`${data.params.map((p) => {
      const open = memory.param === p.n;
      return html`<div class="ex-param"><button type="button" class="ex-problem" aria-expanded="${String(open)}" data-step-act="param" data-n="${p.n}">
          <code>{${p.n}}</code><span>${S.uses(p.count)}</span><span class="ex-dim">${S.guarded(p.markers)}</span><span class="ex-dim">${S.unguarded(p.unguarded)}</span></button>
        ${open
          ? html`<div class="ex-param-detail"><input class="nc-input" data-value="${p.n}" autocomplete="off" spellcheck="false" aria-label="${S.valueOf(p.n)}" placeholder="${S.value}">${p.uses.map((use) => {
              const line = lineOf(starts, use.from);
              return html`<button type="button" class="ex-problem" data-step-act="step" data-at="${use.from}" title="${S.useKind[use.kind]}"><span class="ex-dim">${line}</span><code>${lineText(line)}</code></button>`;
            })}</div>`
          : ""}</div>`;
    })}`;
  }

  function problemsView() {
    if (!data.problems.length) return empty(S.noProblems, S.noProblemsHint);
    const starts = lineStarts(data.text);
    const shown = bySeverity(data.problems).filter(
      (p) => !memory.hidden.has(p.severity) && (!memory.inStep || (p.statement === memory.inStep.statement && p.step === memory.inStep.step)),
    );
    if (!shown.length) return html`<p class="ex-steps-none ex-dim">${S.noProblemMatch}</p>`;
    return html`${shown.map((p) => {
      const statement = data.outline.statements[p.statement];
      const where = p.step === undefined ? (statement ? S.kind[statement.kind] : "") : p.step || S.main;
      return html`<button type="button" class="ex-problem" data-step-act="step" data-at="${p.from}">
        <span class="nc-dot nc-tone-${TONES[p.severity]}" role="img" aria-label="${S.severity[p.severity]}"></span>
        <span class="ex-problem-text">${problemMessage(p)}</span><span class="ex-dim">${where}</span><span class="ex-dim">${S.line(lineOf(starts, p.from))}</span></button>`;
    })}`;
  }

  function topView() {
    if (memory.tab === "steps") {
      const { statements, tables } = data.outline;
      const ctes = statements.reduce((n, s) => n + s.steps.filter((x) => x.kind === "cte").length, 0);
      return html`<span class="ex-dim">${S.counts(statements.length, ctes, tables.length)}</span>${statements.length ? html`<input class="nc-input" type="search" data-filter placeholder="${S.filter}" aria-label="${S.filter}">` : ""}`;
    }
    if (memory.tab !== "problems" || !data.problems.length) return html``;
    return html`<span class="nc-chips">${SEVERITIES.map((s) => {
      const count = data.problems.filter((p) => p.severity === s).length;
      return html`<button type="button" class="nc-chip nc-tone-${TONES[s]}" aria-pressed="${String(!memory.hidden.has(s))}" data-step-act="severity" data-severity="${s}" ${count ? "" : "disabled"}>${S.severity[s]} <span class="nc-chip-count">${count}</span></button>`;
    })}</span>${memory.inStep
      ? html`<span class="ex-dim">${S.inStep(memory.inStep.step || S.main)}</span><button type="button" class="nc-btn" data-size="sm" data-variant="quiet" data-step-act="all">${S.showAll}</button>`
      : ""}`;
  }

  function draw(): void {
    const worst = worstSeverity(data.problems);
    render(
      tabs,
      html`${TABS.map((id) => {
        const count = id === "params" ? data.params.length : id === "problems" ? data.problems.length : 0;
        const tone = id === "problems" && worst ? `nc-tone-${TONES[worst]}` : "";
        return html`<button type="button" class="ex-steps-tab" role="tab" aria-selected="${String(memory.tab === id)}" tabindex="${memory.tab === id ? 0 : -1}" data-step-act="tab" data-tab="${id}">${S.tabs[id]}${count ? html` <span class="nc-badge ${tone}">${count}</span>` : ""}</button>`;
      })}`,
    );
    const isGraph = memory.tab === "graph";
    graphHost.hidden = !isGraph;
    list.hidden = isGraph;
    render(top, topView());
    const filter = top.querySelector<HTMLInputElement>("[data-filter]");
    if (filter && filter.value !== memory.filter) filter.value = memory.filter;
    if (isGraph) return graph.update(data.outline, data.problems, cursor);
    drawList();
  }

  function drawList(): void {
    render(list, memory.tab === "steps" ? stepsView() : memory.tab === "params" ? paramsView() : problemsView());
    const value = list.querySelector<HTMLInputElement>("[data-value]");
    const held = value && (memory.values[Number(value.dataset.value)] ?? "");
    if (value && value.value !== held) value.value = held!;
  }

  function reveal(key: string): void {
    list.querySelector(`[data-step="${key}"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  function select(tab: StepsTab): void {
    memory.tab = tab;
    memory.inStep = undefined;
    draw();
  }

  const acts: Record<string, (target: HTMLElement) => void> = {
    close: () => options.onClose(),
    tab: (t) => select(t.dataset.tab as StepsTab),
    step: (t) => options.onJump(Number(t.dataset.at)),
    "in-step"(t) {
      select("problems");
      memory.inStep = { statement: Number(t.dataset.statement), step: t.dataset.name! };
      draw();
    },
    feed(t) {
      const si = Number(t.dataset.statement);
      const name = t.dataset.name!;
      const steps = data.outline.statements[si]?.steps ?? [];
      const i = steps.findIndex((x) => (name ? x.name === name : x.kind === "main"));
      const step = steps[i];
      if (!step) return;
      memory.filter = "";
      draw();
      reveal(`${si}:${i}`);
      options.onJump(step.nameFrom ?? step.from);
    },
    param(t) {
      const n = Number(t.dataset.n);
      memory.param = memory.param === n ? undefined : n;
      drawList();
      const p = data.params.find((x) => x.n === n);
      const starts = lineStarts(data.text);
      // Stays put when the cursor is already on a line that uses it.
      if (memory.param !== undefined && p?.uses[0] && !p.uses.some((u) => lineOf(starts, u.from) === lineOf(starts, cursor))) options.onJump(p.uses[0].from);
    },
    severity(t) {
      const s = t.dataset.severity as SqlLintSeverity;
      if (!memory.hidden.delete(s)) memory.hidden.add(s);
      draw();
    },
    all() {
      memory.inStep = undefined;
      draw();
    },
  };
  el.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>("[data-step-act]");
    if (target) acts[target.dataset.stepAct!]!(target);
  });
  el.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.dataset.value !== undefined) memory.values[Number(input.dataset.value)] = input.value;
    else if (input.dataset.filter !== undefined) {
      memory.filter = input.value;
      drawList();
    }
  });
  tabs.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    select(TABS[(TABS.indexOf(memory.tab) + step + TABS.length) % TABS.length]!);
    tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  });

  return {
    el,
    select,
    update(analysis, at) {
      const changed = analysis !== data;
      data = analysis;
      cursor = at;
      const next = activeStep();
      const moved = next !== active;
      active = next;
      if (changed) draw();
      else if (memory.tab === "graph") graph.update(data.outline, data.problems, cursor);
      else if (memory.tab === "params" || (moved && memory.tab === "steps")) drawList();
      if (moved && next && memory.tab === "steps") reveal(next);
    },
  };
}
