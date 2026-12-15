import type { AccountUsage, AgentsUsage, Totals } from "@kedalion/contract/agents";
import { barChart } from "@kedalion/nocturne/bar-chart.js";
import { limitMeters, periodBlocks } from "@kedalion/nocturne/usage-limit-card.js";
import { effect, signal } from "../../../ui/src/core/signal";
import type { AgentsCtx, InsightTab } from "../ctx";
import { agentsUsageStrings as S } from "@kedalion/strings";
import { fmt } from "../fmt";
import { icon } from "../panes/dom";
import { hasPlan, isStale, liveLimit, modelLine, money, resetLabel, shortDuration, shownPercent } from "./format";

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const tk = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)));

function limitsBlock(a: AccountUsage, now: number, withName: boolean): HTMLElement {
  const sec = mk("section", "in-sec");
  if (withName) {
    const h = mk("h3", "us-accname");
    h.append(icon("bot"), a.label);
    const b = mk("span", "nc-badge", a.planKind);
    b.setAttribute("data-variant", "quiet");
    h.append(b);
    sec.append(h);
  }
  const box = mk("section", "nc-usage-limit");
  box.setAttribute("aria-label", S.limits);
  if (!hasPlan(a.planKind, "subscription")) {
    const head = mk("header");
    head.append(mk("b", "", S.limits));
    const b = mk("span", "nc-badge", S.budgetPlan);
    b.setAttribute("data-variant", "quiet");
    head.append(b);
    box.append(head, mk("p", "in-note", S.budgetPlanNote));
    sec.append(box);
    return sec;
  }
  const win = (key: "fiveHour" | "sevenDay", label: string) => {
    const l = liveLimit(a.limits[key], now);
    return { label, pct: l ? shownPercent(l.percent) : null, resets: l && l.resetsAt !== null ? resetLabel(l.resetsAt, key) : "" };
  };
  limitMeters(box, {
    windows: [win("fiveHour", S.window5h), win("sevenDay", S.windowWeek)],
    stale: isStale(a.latest?.ageMs) ? shortDuration(a.latest?.ageMs ?? 0) : "",
    model: modelLine(a.latest?.model, a.latest?.effort) ?? "",
  });
  sec.append(box);
  return sec;
}

function periods(t: { today: Totals; last7: Totals; last30: Totals }, cur: string, estimate: boolean): HTMLElement {
  const box = mk("div", "nc-usage-periods");
  const pairs = (x: Totals) => [
    [S.input, tk(x.input)],
    [S.output, tk(x.output)],
    [S.cacheWrite, tk(x.cacheWrite)],
    [S.cacheRead, tk(x.cacheRead)],
  ];
  periodBlocks(
    box,
    [
      { name: S.periodToday, usd: t.today.usd, pairs: pairs(t.today), estimate },
      { name: S.periodWeek, usd: t.last7.usd, pairs: pairs(t.last7), estimate },
      { name: S.periodMonth, usd: t.last30.usd, pairs: pairs(t.last30), estimate },
    ],
    (v: number) => money(v, cur),
  );
  return box;
}

function table(title: string, head: string[], rows: string[][], empty: string): HTMLElement {
  const sec = mk("section", "in-sec");
  sec.append(mk("h3", "nc-label", title));
  if (rows.length === 0) {
    sec.append(mk("p", "in-note", empty));
    return sec;
  }
  const wrap = mk("div", "nc-table-wrap");
  const t = mk("table", "nc-table");
  const tr = mk("tr");
  head.forEach((h, i) => tr.append(mk("th", i === head.length - 1 ? "nc-num-cell" : "", h)));
  const thead = mk("thead");
  thead.append(tr);
  t.append(thead);
  const body = mk("tbody");
  for (const r of rows) {
    const row = mk("tr");
    r.forEach((c, i) => row.append(mk("td", i === r.length - 1 ? "nc-num-cell" : i === 0 ? "nc-trunc" : "in-faint", c)));
    body.append(row);
  }
  t.append(body);
  wrap.append(t);
  sec.append(wrap);
  return sec;
}

/** The usage body for one `agents.usage` object. Exported for tests. */
export function renderUsage(body: HTMLElement, u: AgentsUsage, opts: { split: boolean; now: number; sessionName(id: string): string }): void {
  const cur = u.display.noRate ? "USD" : u.display.currency;
  const multi = u.accounts.length > 1;
  const split = opts.split && multi;
  const col = mk("div", "in-col");
  const empty = u.totals.last30.usd === 0;

  if (empty) col.append(mk("p", "nc-usage-empty", S.noUsageYet));
  else {
    for (const a of u.accounts) col.append(limitsBlock(a, opts.now, multi));
    const groups: { acc?: AccountUsage; totals: AgentsUsage["totals"]; est: boolean }[] = split
      ? u.accounts.map((a) => ({ acc: a, totals: a.summary, est: a.planKind === "subscription" }))
      : [{ totals: u.totals, est: u.accounts.length > 0 && u.accounts.every((a) => a.planKind === "subscription") }];
    for (const g of groups) {
      const sec = mk("section", "us-acc");
      if (g.acc) {
        const h = mk("h3", "us-accname");
        h.append(icon("bot"), g.acc.label);
        sec.append(h);
      }
      sec.append(periods(g.totals, cur, g.est));
      col.append(sec);
    }
    const bars = mk("section", "in-sec");
    const head = mk("header");
    head.append(mk("h3", "nc-label", S.last30));
    const burn = mk("span", "nc-usage-burn in-end");
    burn.title = S.burnTip;
    burn.append(`${S.burn} `, mk("b", "", money(u.burnPerHour, cur)), mk("span", "", S.perHour));
    head.append(burn);
    bars.append(head);
    const fig = mk("figure", "nc-bars");
    bars.append(fig);
    const data = u.daily.map((d) => ({ label: d.day, value: Math.max(0, d.usd) }));
    const max = Math.max(0.01, ...data.map((d) => d.value));
    barChart(fig, { title: S.daily, data, format: (v: number) => money(v, cur), max, mark: data.length - 1, axis: [S.daysAgo, S.todayAxis] });
    bars.append(mk("p", "in-note", fmt(S.todaySummary, { amount: money(u.spend.day, cur) })));
    col.append(bars);

    const base = (p: string): string => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
    const sessions = u.top.sessions.map((s) => [opts.sessionName(s.session), base(s.project), money(s.usd, cur)]);
    const grid = mk("div", "us-grid");
    grid.append(table(S.bySession, [S.colSession, S.colProject, S.colCost], sessions, S.noSessions));
    grid.append(table(S.byProject, [S.colProject, S.colCost], u.top.projects.map((p) => [p.label, money(p.usd, cur)]), S.noProjects));
    grid.append(table(S.byModel, [S.colModel, S.colCost], u.top.models.map((m) => [m.model, money(m.usd, cur)]), S.noModels));
    col.append(grid);
    if (u.unpriced.tokens > 0) {
      const n = mk("p", "in-note", fmt(S.unpriced, { n: u.unpriced.tokens.toLocaleString("en-US") }));
      n.title = u.unpriced.models.join(", ");
      col.append(n);
    }
  }
  if (u.budgets.length > 0) {
    const sec = mk("section", "in-sec");
    sec.append(mk("h3", "nc-label", S.budgets));
    for (const b of u.budgets) {
      const read = mk("div", "nc-usage-read");
      read.append(
        mk("span", "", `${b.period}${b.project ? ` · ${b.project}` : ""}`),
        mk("span", "", fmt(S.budgetLine, { spent: money(b.spent, b.currency), amount: money(b.amount, b.currency), pct: b.percent === null ? "—" : shownPercent(b.percent) })),
        mk("span", "", fmt(S.budgetDaysLeft, { n: b.daysLeft })),
        mk("span", "", fmt(S.budgetProjection, { amount: money(b.projection, b.currency) })),
      );
      sec.append(read);
    }
    col.append(sec);
  }
  body.replaceChildren(col);
}

/** The Usage view: renders the `agents.usage` object, "Loading…" until the first one. No polling. */
export function mountUsageView(el: HTMLElement, ctx: AgentsCtx): () => void {
  const root = mk("div", "ag-usage-view");
  const tools = mk("div", "us-tools");
  const body = mk("div", "in-body");
  root.append(tools, body);
  el.append(root);
  const split = signal(false);
  const now = signal(Date.now());
  const tick = setInterval(() => now.set(Date.now()), 30_000);
  const dispose = effect(() => {
    const u = ctx.store.usage.get();
    const isSplit = split.get();
    const t = now.get();
    tools.replaceChildren();
    if (!u) {
      const st = mk("div", "nc-empty");
      st.setAttribute("role", "status");
      st.append(mk("p", "", S.loading));
      body.replaceChildren(st);
      return;
    }
    if (u.accounts.length > 1) {
      tools.append(mk("span", "nc-label", S.show));
      const set = mk("fieldset", "nc-seg");
      set.setAttribute("aria-label", S.accounts);
      for (const [v, label] of [[false, S.combined], [true, S.byAccount]] as const) {
        const l = mk("label");
        const r = mk("input");
        r.type = "radio";
        r.name = "usage-split";
        r.checked = v === isSplit;
        r.addEventListener("change", () => split.set(v));
        l.append(r, label);
        set.append(l);
      }
      tools.append(set);
    }
    const note = mk("span", "in-note", S.machineNote);
    if (u.display.noRate) {
      const b = mk("span", "nc-badge nc-tone-warn", S.noRate);
      b.title = fmt(S.noRateTip, { currency: u.display.currency });
      note.append(" ", b);
    }
    tools.append(note);
    const sessions = ctx.store.sessions.get();
    renderUsage(body, u, {
      split: isSplit,
      now: t,
      sessionName: (id) => sessions.find((s) => s.id === id)?.displayName ?? id.slice(0, 8),
    });
  });
  return () => {
    dispose();
    clearInterval(tick);
    root.remove();
  };
}

export const usageTab: InsightTab = {
  id: "usage",
  title: S.viewTitle,
  mount: (el, ctx) => mountUsageView(el, ctx),
};
