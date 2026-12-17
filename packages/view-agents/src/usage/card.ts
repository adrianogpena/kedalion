import type { AccountUsage, AgentSessionView, AgentsUsage, BudgetView } from "@kedalion/contract/agents";
import { setting } from "../../../ui/src/core/config";
import { effect, signal } from "../../../ui/src/core/signal";
import type { AgentsCtx } from "../ctx";
import { agentsUsageStrings as S } from "@kedalion/strings";
import { fmt } from "../fmt";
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
  windowLabel,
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
  const context = session?.contextPercent ?? session?.startupContextPercent ?? undefined;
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

function renderFull(root: HTMLElement, s: CardState, ctx: AgentsCtx, head?: HTMLElement): void {
  const { account: a, usage, session, now, thresholds } = s;
  const cur = currencyOf(usage);
  const stale = isStale(a.latest?.ageMs);
  const staleTitle = stale ? fmt(S.stale, { age: shortDuration(a.latest?.ageMs ?? 0) }) : undefined;
  const model = modelLine(session?.model ?? a.latest?.model, session?.effort ?? a.latest?.effort);
  const version = session?.version ?? a.latest?.version;

  const sub = hasPlan(a.planKind, "subscription");
  const bud = hasPlan(a.planKind, "budget");
  const cost = usage.accountCost[a.id];

  const cache = asCache(session?.cacheState) ?? asCache(a.latest?.cacheState);
  const cs = cache ? cacheState(cache, now) : undefined;
  if (s.showAccountLabel || cs) {
    const top = mk("div", "ag-uhead");
    if (s.showAccountLabel) top.append(mk("span", "ag-uaccount nc-trunc", a.label));
    if (cs) {
      const short = cs.warm ? fmt(S.cacheWarm, { n: cs.minutesLeft }) : fmt(S.cacheCold, { since: cs.since });
      const cacheEl = mk("span", "ag-ucache", s.showAccountLabel ? short : cs.warm ? fmt(S.cacheWarmFull, { n: cs.minutesLeft }) : fmt(S.cacheColdFull, { since: cs.since }));
      cacheEl.title = cs.warm ? fmt(S.cacheWarmTip, { n: cs.minutesLeft }) : fmt(S.cacheColdTip, { since: cs.since });
      top.append(cacheEl);
    }
    root.append(top);
  }
  if (model) {
    const badge = mk("span", "nc-badge ag-umodel", model);
    badge.setAttribute("data-variant", "quiet");
    if (version) badge.title = fmt(S.versionTip, { version });
    (head ?? root).append(badge);
  }

  if (!sub) {
    const trend = costTrend(cost?.today, cost?.yesterday);
    const line = mk("div", "mk-line ag-utoday");
    const left = mk("span");
    left.append(S.today);
    const right = mk("span", "nc-num ag-today");
    right.title = S.vsYesterday;
    right.append(mk("b", "", money(cost?.today, cur)));
    if (trend && trend.dir !== "flat") {
      right.append(" ", mk("small", "", `${trend.dir === "up" ? "↑" : "↓"}${trend.pct !== undefined ? ` ${trend.pct}%` : ""}`));
    }
    line.append(left, right);
    root.append(line);
  }

  const context = session?.contextPercent ?? session?.startupContextPercent ?? undefined;
  root.append(
    meterEl({
      label: S.contextLabel,
      percent: typeof context === "number" ? context : undefined,
      tone: typeof context === "number" ? tone("context", context, thresholds) : undefined,
      warn: thresholds.context[0],
      crit: thresholds.context[1],
      text: typeof context === "number" ? `${shownPercent(context)}%${session?.contextWindow ? ` of ${windowLabel(session.contextWindow)}` : ""}` : undefined,
    }),
  );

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
export function mountUsageCard(el: HTMLElement, ctx: AgentsCtx, head?: HTMLElement): () => void {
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
    head?.querySelector(".ag-umodel")?.remove();
    if (!shown) return;
    const state = cardState(ctx, now.get());
    root.toggleAttribute("data-compact", !!state?.compact);
    if (!state) {
      root.append(mk("div", "ag-ucompact", S.noData));
      return;
    }
    if (state.compact) renderCompact(root, state);
    else renderFull(root, state, ctx, head);
  });
  return () => {
    dispose();
    stop();
    head?.querySelector(".ag-umodel")?.remove();
    root.remove();
  };
}
