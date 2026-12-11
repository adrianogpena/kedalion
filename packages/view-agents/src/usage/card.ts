import type { AccountUsage, AgentSessionView, AgentsUsage, BudgetView } from "@kedalion/contract/agents";
import { setting } from "../../../ui/src/core/config";
import { effect, signal } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";
import { fmt, usageStrings as S } from "../strings/usage";
import {
  asCache,
  budgetTone,
  cacheState,
  clampPercent,
  compactParts,
  costTrend,
  hasPlan,
  isStale,
  liveLimit,
  modelLine,
  money,
  pickAccount,
  pickBudget,
  resetLabel,
  sessionOf,
  shortDuration,
  shownPercent,
  thresholdPair,
  tone,
  type Thresholds,
  type Tone,
  type UsageMetric,
} from "./format";

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function usageThresholds(): Thresholds {
  const pair = (m: UsageMetric) => thresholdPair(m, setting<unknown>(`usage.${m}.warn`), setting<unknown>(`usage.${m}.crit`));
  return { context: pair("context"), fiveHour: pair("fiveHour"), sevenDay: pair("sevenDay") };
}

export interface MeterSpec {
  label: string;
  percent?: number;
  tone?: Tone;
  warn: number;
  crit: number;
  stale?: boolean;
  title?: string;
  note?: string;
  text?: string;
}

/** A nocturne meter row; no percent shows an em dash. */
export function meterEl(m: MeterSpec): HTMLElement {
  const has = m.percent !== undefined;
  const root = mk("div", `nc-meter${has && m.tone && m.tone !== "ok" ? ` nc-tone-${m.tone}` : ""}${m.stale ? " ag-stale" : ""}`);
  if (m.title) root.title = m.title;
  const head = mk("span", "nc-meter-head");
  head.append(mk("span", "", m.label));
  const num = mk("span", "nc-num");
  if (has) {
    if (m.text !== undefined) num.textContent = m.text;
    else {
      num.append(String(shownPercent(m.percent as number)));
      num.append(mk("small", "", S.used));
    }
  } else {
    num.textContent = S.noReading;
  }
  head.append(num);
  root.append(head);
  if (has) {
    const bar = mk("meter", "nc-meter-bar");
    bar.setAttribute("min", "0");
    bar.setAttribute("max", "100");
    bar.setAttribute("low", String(m.warn));
    bar.setAttribute("high", String(m.crit));
    bar.setAttribute("optimum", "0");
    bar.setAttribute("value", String(clampPercent(m.percent as number)));
    root.append(bar);
  }
  if (m.note) root.append(mk("small", "ag-uresets", m.note));
  return root;
}

interface CardState {
  usage: AgentsUsage;
  account: AccountUsage;
  session?: AgentSessionView;
  showAccountLabel: boolean;
  now: number;
  compact: boolean;
  thresholds: Thresholds;
  installed?: boolean;
}

function budgetLabel(b: BudgetView): string {
  return b.period === "day" ? S.budgetDay : b.period === "week" ? S.budgetWeek : S.budgetMonth;
}

function currencyOf(usage: AgentsUsage): string {
  return usage.display.noRate ? "USD" : usage.display.currency;
}

/** The compact one-line form. */
export function compactText(s: CardState): string {
  const { account: a, usage, session } = s;
  const cost = usage.accountCost[a.id];
  const budget = pickBudget(usage.budgets, a.id);
  const context = session?.contextPercent ?? undefined;
  const parts = compactParts({
    kind: a.planKind,
    today: cost ? money(cost.today, currencyOf(usage)) : undefined,
    context,
    fiveHour: liveLimit(a.limits.fiveHour, s.now)?.percent,
    sevenDay: liveLimit(a.limits.sevenDay, s.now)?.percent,
    budget: budget && budget.percent !== null ? { period: budget.period === "day" ? "day" : budget.period === "week" ? "week" : "month", percent: budget.percent } : undefined,
  });
  return parts.join(" · ") || S.noData;
}

function renderFull(root: HTMLElement, s: CardState, ctx: AgentsCtx): void {
  const { account: a, usage, session, now, thresholds } = s;
  const cur = currencyOf(usage);
  const stale = isStale(a.latest?.ageMs);
  const staleTitle = stale ? fmt(S.stale, { age: shortDuration(a.latest?.ageMs ?? 0) }) : undefined;
  const model = modelLine(session?.model ?? a.latest?.model, session?.effort ?? a.latest?.effort);
  const version = session?.version ?? a.latest?.version;

  const sub = hasPlan(a.planKind, "subscription");
  const bud = hasPlan(a.planKind, "budget");
  const cost = usage.accountCost[a.id];

  if (model) {
    const badge = mk("span", "nc-badge ag-umodel", model);
    badge.setAttribute("data-variant", "quiet");
    if (version) badge.title = fmt(S.versionTip, { version });
    root.append(badge);
  }

  const trend = costTrend(cost?.today, cost?.yesterday);
  const line = mk("div", "mk-line ag-utoday");
  const left = mk("span");
  left.append(sub ? S.todayEstimate : S.today);
  if (sub) left.title = S.todayEstimateTip;
  const right = mk("span", "nc-num ag-today");
  right.title = S.vsYesterday;
  right.append(mk("b", "", money(cost?.today, cur)));
  if (trend && trend.dir !== "flat") {
    right.append(" ", mk("small", "", `${trend.dir === "up" ? "↑" : "↓"}${trend.pct !== undefined ? ` ${trend.pct}%` : ""}`));
  }
  line.append(left, right);
  root.append(line);

  const limit = (key: "fiveHour" | "sevenDay", label: string) => {
    const l = liveLimit(a.limits[key], now);
    root.append(
      meterEl({
        label,
        percent: l?.percent,
        tone: l ? tone(key, l.percent, thresholds) : undefined,
        warn: thresholds[key][0],
        crit: thresholds[key][1],
        stale: !!l && stale,
        title: l ? staleTitle : S.installTip,
        note: l && l.resetsAt !== null ? fmt(S.resets, { time: resetLabel(l.resetsAt, key) }) : undefined,
      }),
    );
  };
  if (sub) {
    limit("fiveHour", S.fiveHour);
    limit("sevenDay", S.weekly);
  }

  if (bud) {
    const b = pickBudget(usage.budgets, a.id);
    if (b && b.percent !== null) {
      root.append(
        meterEl({
          label: budgetLabel(b),
          percent: b.percent,
          tone: budgetTone(b.percent, b.warnAt, b.critAt),
          warn: b.warnAt,
          crit: b.critAt,
          text: fmt(S.budgetLine, { spent: money(b.spent, b.currency), amount: money(b.amount, b.currency), pct: shownPercent(b.percent) }),
        }),
      );
    } else {
      const set = mk("button", "nc-btn ag-uset", S.setBudget);
      set.type = "button";
      set.setAttribute("data-size", "sm");
      set.setAttribute("data-variant", "quiet");
      set.addEventListener("click", (e) => {
        e.stopPropagation();
        ctx.open({ kind: "usage" });
      });
      root.append(set);
    }
  }

  const tail = mk("div", "mk-line");
  const context = session?.contextPercent;
  const ctxEl = mk("span", "ag-uctx", typeof context === "number" ? fmt(S.context, { n: shownPercent(context) }) : "");
  if (typeof context === "number") ctxEl.classList.add(`ag-tone-${tone("context", context, thresholds)}`);
  const cache = asCache(a.latest?.cacheState);
  const cs = cache ? cacheState(cache, now) : undefined;
  const cacheEl = mk("span", "ag-ucache", cs ? (cs.warm ? fmt(S.cacheWarm, { n: cs.minutesLeft }) : fmt(S.cacheCold, { since: cs.since })) : "");
  if (cs) cacheEl.title = S.cacheTip;
  if (typeof context === "number" || cs) {
    tail.append(ctxEl, cacheEl);
    root.append(tail);
  }
  if (s.showAccountLabel) root.append(mk("div", "ag-uaccount", fmt(S.account, { label: a.label })));
}

function renderCompact(root: HTMLElement, s: CardState): void {
  const text = compactText(s);
  root.append(mk("div", "ag-ucompact", text));
}

function cardState(ctx: AgentsCtx, now: number): CardState | undefined {
  const usage = ctx.store.usage.get();
  if (!usage || usage.accounts.length === 0) return undefined;
  const focus = ctx.focus.get();
  const sid = focus?.kind === "session" ? focus.id : ctx.selection.get()[0];
  const session = sessionOf(ctx.store.sessions.get(), sid);
  const account = pickAccount(usage.accounts, session?.account, setting<string | undefined>("agents.accounts.activeAccount") || undefined);
  if (!account) return undefined;
  return {
    usage,
    account,
    session,
    showAccountLabel: usage.accounts.length > 1,
    now,
    compact: setting<boolean | undefined>("usage.compact") === true,
    thresholds: usageThresholds(),
  };
}

/** Starts the 30 s clock tick; returns the signal and its stop function. */
function clock() {
  const now = signal(Date.now());
  const id = setInterval(() => now.set(Date.now()), 30_000);
  return { now, stop: () => clearInterval(id) };
}

/**
 * The sidebar Usage card: 5h / 7d / context meters, budget bar and cost of the account of the selected session.
 * Hidden when `usage.show` is off; `data-pinned` follows `usage.pinBottom`; a click opens the Usage view.
 */
export function mountUsageCard(el: HTMLElement, ctx: AgentsCtx): () => void {
  const root = mk("section", "ag-ucard");
  root.setAttribute("aria-label", S.card);
  root.tabIndex = 0;
  root.setAttribute("role", "button");
  root.title = S.cardOpen;
  const open = () => ctx.open({ kind: "usage" });
  root.addEventListener("click", open);
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });
  el.append(root);
  const { now, stop } = clock();
  const dispose = effect(() => {
    const shown = setting<boolean | undefined>("usage.show") !== false;
    root.hidden = !shown;
    root.toggleAttribute("data-pinned", setting<boolean | undefined>("usage.pinBottom") !== false);
    root.replaceChildren();
    if (!shown) return;
    const state = cardState(ctx, now.get());
    root.toggleAttribute("data-compact", !!state?.compact);
    if (!state) {
      root.append(mk("div", "ag-ucompact", S.noData));
      return;
    }
    if (state.compact) renderCompact(root, state);
    else renderFull(root, state, ctx);
  });
  return () => {
    dispose();
    stop();
    root.remove();
  };
}

/** Latest model, effort and context of the focused session. */
export function mountStatuslineCard(el: HTMLElement, ctx: AgentsCtx): () => void {
  const root = mk("section", "ag-ustatus");
  root.setAttribute("aria-label", S.statusline);
  el.append(root);
  const dispose = effect(() => {
    root.replaceChildren();
    const thresholds = usageThresholds();
    const focus = ctx.focus.get();
    const sid = focus?.kind === "session" ? focus.id : ctx.selection.get()[0];
    const session = sessionOf(ctx.store.sessions.get(), sid);
    const usage = ctx.store.usage.get();
    const account = usage ? pickAccount(usage.accounts, session?.account, undefined) : undefined;
    const model = modelLine(session?.model ?? account?.latest?.model, session?.effort ?? account?.latest?.effort);
    const context = session?.contextPercent ?? undefined;
    if (!model && context === undefined) {
      root.append(mk("div", "ag-ucompact", S.statuslineNone));
      return;
    }
    if (model) {
      const badge = mk("span", "nc-badge ag-umodel", model);
      badge.setAttribute("data-variant", "quiet");
      const version = session?.version ?? account?.latest?.version;
      if (version) badge.title = fmt(S.versionTip, { version });
      root.append(badge);
    }
    if (context !== undefined) {
      root.append(
        meterEl({
          label: fmt(S.context, { n: shownPercent(context) }),
          percent: context,
          tone: tone("context", context, thresholds),
          warn: thresholds.context[0],
          crit: thresholds.context[1],
          text: `${shownPercent(context)}%`,
        }),
      );
    }
  });
  return () => {
    dispose();
    root.remove();
  };
}
