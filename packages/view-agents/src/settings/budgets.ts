import type { AgentAccount, AgentsProject, BudgetPeriod, BudgetView } from "@kedalion/contract/agents";
import { notify as realNotify, type Notify } from "../../../ui/src/core/services";
import { call as realCall } from "../api";
import { agentsSettingsStrings as S } from "@kedalion/strings";

export interface BudgetsDeps {
  call: typeof realCall;
  notify: Pick<Notify, "errorBar">;
}

const ERROR_KEY = "agents.budgets";
const NUMERIC = ["amount", "resetDay", "warnAt", "critAt"] as const;

interface Card {
  id: string | null;
  account: string;
  project: string;
  amount: number;
  currency: string;
  period: BudgetPeriod;
  resetDay: number;
  warnAt: number;
  critAt: number;
  view: BudgetView | null;
  err: string;
}

const fmt = (s: string, p: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ""));
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function money(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(value);
  } catch {
    return `${currency} ${value}`;
  }
}

/** The first problem of a budget card, or "". Reset day only matters for week and month budgets. */
export function validateBudget(c: Pick<Card, "amount" | "currency" | "period" | "resetDay" | "warnAt" | "critAt">): string {
  if (!/^[A-Z]{3}$/.test(c.currency)) return S.errCurrency;
  if (!(c.critAt > c.warnAt) || c.warnAt < 1 || c.critAt > 1000) return S.errCritWarn;
  if (c.period === "week" && (c.resetDay < 1 || c.resetDay > 7)) return S.errResetWeek;
  if (c.period === "month" && (c.resetDay < 1 || c.resetDay > 28)) return S.errResetMonth;
  return "";
}

function fromView(v: BudgetView): Card {
  return {
    id: String(v.id),
    account: v.account,
    project: v.project ?? "",
    amount: v.amount,
    currency: v.currency,
    period: v.period,
    resetDay: v.resetDay,
    warnAt: v.warnAt,
    critAt: v.critAt,
    view: v,
    err: "",
  };
}

function blank(currency: string): Card {
  return { id: null, account: "", project: "", amount: 50, currency, period: "week", resetDay: 1, warnAt: 80, critAt: 100, view: null, err: "" };
}

/** Mounts the budgets editor (Settings > Agents > Usage). Each change saves at once through `agents.budget.put/delete`. */
export function mountBudgets(el: HTMLElement, deps: Partial<BudgetsDeps> & { currency?: () => string } = {}): () => void {
  const call = deps.call ?? realCall;
  const notify = deps.notify ?? realNotify;
  const defaultCurrency = deps.currency ?? (() => "USD");
  let gone = false;
  let state: "loading" | "ok" | "failed" = "loading";
  let cards: Card[] = [];
  let accounts: AgentAccount[] = [];
  let projects: AgentsProject[] = [];
  let busy = false;

  const root = document.createElement("section");
  root.className = "nc-setrows ag-budgets";
  root.setAttribute("aria-label", S.budgets);
  el.append(root);

  const errBar = (t: string | undefined) => notify.errorBar(ERROR_KEY, t);

  async function load(): Promise<void> {
    try {
      const [b, a, p] = await Promise.all([
        call("budget.list", {}),
        call("accounts.list", {}).catch(() => ({ accounts: [] as AgentAccount[], active: "" })),
        call("projects.list", {}).catch(() => ({ projects: [] as AgentsProject[] })),
      ]);
      if (gone) return;
      accounts = a.accounts;
      projects = p.projects;
      cards = [...b.budgets.map(fromView), ...cards.filter((c) => c.id === null)];
      state = "ok";
    } catch {
      if (gone) return;
      state = "failed";
    }
    draw();
  }

  const select = (field: string, i: number, opts: [string, string][], cur: string, label: string) =>
    `<div class="nc-field"><label for="bd-${field}-${i}">${esc(label)}</label><span class="nc-input-wrap" data-end><select class="nc-input" id="bd-${field}-${i}" data-f="${field}" data-i="${i}">${opts
      .map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`)
      .join("")}</select><svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-down"/></svg></span></div>`;

  const input = (field: string, i: number, value: string | number, label: string, extra = "") =>
    `<div class="nc-field"><label for="bd-${field}-${i}">${esc(label)}</label><input class="nc-input" id="bd-${field}-${i}" data-f="${field}" data-i="${i}" value="${esc(value)}" autocomplete="off" ${extra}></div>`;

  function cardHtml(c: Card, i: number): string {
    const projOpts: [string, string][] = [["", S.allProjects], ...projects.map((p): [string, string] => [p.key, p.name])];
    if (c.project && !projects.some((p) => p.key === c.project)) projOpts.push([c.project, c.project]);
    const acctOpts: [string, string][] = [["", S.allAccounts], ...accounts.map((a): [string, string] => [a.id, a.label])];
    if (c.account && !accounts.some((a) => a.id === c.account)) acctOpts.push([c.account, c.account]);
    const periods = (Object.keys(S.periods) as BudgetPeriod[]).map((p): [string, string] => [p, S.periods[p]]);
    const v = c.view;
    let meter = "";
    if (v) {
      const parts: string[] = [];
      if (v.noRate || v.spent === null) parts.push(S.noRate);
      else {
        parts.push(fmt(S.meter, { spent: money(v.spent, c.currency), amount: money(c.amount, c.currency), percent: Math.round(v.percent ?? 0) }));
        parts.push(c.period === "day" ? S.dayLeft : fmt(S.daysLeft, { n: v.daysLeft }));
        if (v.projection !== null) parts.push(fmt(S.projection, { value: money(v.projection, c.currency) }));
        if (v.perDayToStay !== null) parts.push(fmt(S.perDay, { value: money(v.perDayToStay, c.currency) }));
      }
      const pct = Math.min(100, Math.max(0, v.percent ?? 0));
      meter = `<div class="ag-meter" aria-hidden="true"><i style="width:${pct}%"></i></div><span class="ag-muted">${esc(parts.join(" · "))}</span>`;
    }
    const reset =
      c.period === "day"
        ? "<span></span>"
        : input("resetDay", i, c.resetDay, c.period === "week" ? S.resetWeek : S.resetMonth, `type="number" min="1" max="${c.period === "week" ? 7 : 28}"`);
    return `<div class="ag-budget" data-card="${i}" role="group" aria-label="${esc(fmt(S.budgetLabel, { n: i + 1 }))}">
      <div class="ag-budget-grid">
        ${select("account", i, acctOpts, c.account, S.account)}
        ${select("project", i, projOpts, c.project, S.project)}
        ${input("amount", i, c.amount, S.amount, 'type="number" min="0" step="0.5"')}
        ${input("currency", i, c.currency, S.currency, 'maxlength="3"')}
        ${select("period", i, periods, c.period, S.period)}
        ${reset}
        ${input("warnAt", i, c.warnAt, S.warnAt, 'type="number" min="1" max="1000"')}
        ${input("critAt", i, c.critAt, S.critAt, 'type="number" min="1" max="1000"')}
      </div>
      <div class="ag-budget-foot">${meter}<span style="flex:1"></span><button class="nc-btn" data-size="sm" data-variant="quiet" type="button" data-rm="${i}">${esc(S.removeBudget)}</button></div>
      <span class="nc-field-error" role="alert">${esc(c.err)}</span></div>`;
  }

  function draw(): void {
    const focused = document.activeElement as HTMLElement | null;
    const keep = focused && root.contains(focused) && focused.id ? `#${focused.id}` : null;
    let body: string;
    if (state === "loading") body = `<p class="ag-line" role="status">${esc(S.budgetsLoading)}</p>`;
    else if (state === "failed")
      body = `<div class="nc-error" role="alert"><div class="nc-error-text">${esc(S.budgetsFailed)}</div><button class="nc-btn" data-size="sm" type="button" data-retry>${esc(S.retry)}</button></div>`;
    else
      body = `${cards.length === 0 ? `<p class="ag-line ag-muted">${esc(S.budgetsEmpty)}</p>` : cards.map(cardHtml).join("")}<div class="ag-budget-bar"><button class="nc-btn" data-size="sm" type="button" data-add>${esc(S.addBudget)}</button></div>`;
    root.innerHTML = `<h3 class="nc-label">${esc(S.budgets)}</h3><small class="nc-setrow-note">${esc(S.budgetsIntro)}</small>${body}`;
    if (keep) root.querySelector<HTMLElement>(keep)?.focus();
  }

  async function remove(i: number): Promise<void> {
    const c = cards[i];
    if (!c) return;
    if (c.id === null) {
      cards.splice(i, 1);
      draw();
      return;
    }
    errBar(undefined);
    try {
      const r = await call("budget.delete", { id: c.id });
      if (gone) return;
      if (!r.ok) errBar(S.errDeleteFailed);
    } catch {
      if (!gone) errBar(S.errDeleteFailed);
    }
    if (gone) return;
    cards = cards.filter((x) => x !== c);
    await load();
  }

  async function save(c: Card): Promise<void> {
    if (busy) return;
    if (!(c.amount > 0)) {
      if (c.id !== null) await remove(cards.indexOf(c));
      return;
    }
    const bad = validateBudget(c);
    c.err = bad;
    if (bad) {
      draw();
      return;
    }
    busy = true;
    errBar(undefined);
    try {
      const r = await call("budget.put", {
        ...(c.id !== null ? { id: c.id } : {}),
        account: c.account,
        ...(c.project ? { project: c.project } : {}),
        amount: c.amount,
        currency: c.currency,
        period: c.period,
        resetDay: c.period === "day" ? 1 : c.resetDay,
        warnAt: c.warnAt,
        critAt: c.critAt,
      });
      if (gone) return;
      if (r.ok) {
        c.id = r.id;
        c.err = "";
        cards = cards.filter((x) => x === c || x.id !== r.id);
      } else c.err = S.errInvalid;
    } catch {
      if (!gone) c.err = S.errSaveFailed;
    } finally {
      busy = false;
    }
    if (gone) return;
    if (c.err) draw();
    else await load();
  }

  root.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const f = t.dataset?.f;
    const c = cards[Number(t.dataset?.i)];
    if (!f || !c) return;
    if ((NUMERIC as readonly string[]).includes(f)) {
      const raw = t.value.trim();
      (c as unknown as Record<string, number>)[f] = raw === "" ? 0 : Number(raw);
    } else if (f === "currency") c.currency = t.value.trim().toUpperCase();
    else if (f === "period") {
      c.period = t.value as BudgetPeriod;
      c.resetDay = 1;
    } else (c as unknown as Record<string, string>)[f] = t.value;
    void save(c);
  });

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const rm = t.closest<HTMLElement>("[data-rm]");
    if (rm) {
      void remove(Number(rm.dataset.rm));
      return;
    }
    if (t.closest("[data-add]")) {
      cards.push(blank(defaultCurrency()));
      draw();
      return;
    }
    if (t.closest("[data-retry]")) {
      state = "loading";
      draw();
      void load();
    }
  });

  draw();
  void load();

  return () => {
    gone = true;
    errBar(undefined);
    root.remove();
  };
}
