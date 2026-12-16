import { saveSetting } from "../../../ui/src/core/config";
import { approvalHook, approvalPrefix, type CustomContext, type RowExtra } from "../../../ui/src/settings/row-extras";
import { agentsSettingsStrings as S } from "@kedalion/strings";

export const AGENTS_PAGE = "agents";
export const USAGE_PAGE = "agents.usage";
export const ACCOUNTS_PAGE = "agents.accounts";

export const PAIR_DEFAULTS = {
  context: { warn: 20, crit: 50 },
  fiveHour: { warn: 50, crit: 80 },
  sevenDay: { warn: 70, crit: 90 },
} as const;

type Meter = keyof typeof PAIR_DEFAULTS;

export const AGENTS_KEYS = [
  "agents.softCap",
  "agents.maxSessionsPerProject",
  "agents.trashRetentionDays",
  "agents.autoSettle",
  "agents.gitStatus",
  "agents.notifyNeedsYou",
  "agents.notifyDone",
  "agents.notifyError",
  "agents.doNotDisturb",
  "agents.claudeCommand",
  "agents.claudeArgs",
  "agents.hooks.onRunning",
  "agents.hooks.onWaiting",
  "agents.hooks.onDone",
  "agents.hooks.onError",
] as const;

export const USAGE_KEYS = [
  "usage.show",
  "usage.pinBottom",
  "usage.compact",
  "usage.context.warn",
  "usage.context.crit",
  "usage.fiveHour.warn",
  "usage.fiveHour.crit",
  "usage.sevenDay.warn",
  "usage.sevenDay.crit",
  "usage.currency",
  "usage.fallbackRate",
] as const;

const fmt = (s: string, p: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ""));

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** True when a pair's crit is not above its warn (the defaults then apply). */
export function pairFallsBack(warn: unknown, crit: unknown): boolean {
  const w = num(warn);
  const c = num(crit);
  return w !== undefined && c !== undefined && !(c > w);
}

const clamp100 = (n: number) => Math.min(100, Math.max(0, n));

/** Warn and crit inputs of one meter side by side; the crit row is hidden, the crit note shows under both. */
function pairControl(meter: Meter) {
  return (host: HTMLElement, ctx: CustomContext): void => {
    const field = (which: "warn" | "crit", label: string, value: unknown): HTMLElement => {
      const wrap = document.createElement("label");
      wrap.className = "ag-set-pair";
      wrap.style.cssText = "display:inline-flex;align-items:center;gap:.4rem";
      const input = document.createElement("input");
      input.className = "nc-input";
      input.type = "text";
      input.inputMode = "numeric";
      input.maxLength = 3;
      input.style.width = "3.5rem";
      input.style.flex = "none";
      input.value = String(num(value) ?? "");
      input.setAttribute("aria-label", `usage.${meter}.${which}`);
      wrap.append(label, input);
      input.addEventListener("change", () => {
        const raw = input.value.trim();
        const n = raw === "" ? Number.NaN : Number(raw);
        if (!Number.isFinite(n)) {
          input.value = String(num(value) ?? "");
          return;
        }
        const v = clamp100(Math.round(n));
        input.value = String(v);
        void saveSetting({ usage: { [meter]: { [which]: v } } });
      });
      return wrap;
    };
    const warn = ctx.value;
    const crit = ctx.get(`usage.${meter}.crit`);
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;gap:1.25rem;flex-wrap:wrap";
    row.append(field("warn", S.pairWarn, warn), field("crit", S.pairCrit, crit));
    host.replaceChildren(row);
    if (pairFallsBack(warn, crit)) {
      const d = PAIR_DEFAULTS[meter];
      const note = document.createElement("small");
      note.className = "ag-set-note";
      note.setAttribute("role", "status");
      note.textContent = fmt(S.pairNote, { warn: d.warn, crit: d.crit });
      host.append(note);
    }
  };
}

/** Number or empty (null); empty means no fallback rate. */
export function fallbackRateControl(host: HTMLElement, ctx: CustomContext): void {
  const input = document.createElement("input");
  input.className = "nc-input";
  input.type = "number";
  input.id = `in-${ctx.key}`;
  input.min = "0";
  input.step = "any";
  input.value = num(ctx.value) !== undefined ? String(ctx.value) : "";
  input.setAttribute("aria-label", ctx.key);
  host.replaceChildren(input);
  input.addEventListener("change", () => {
    const raw = input.value.trim();
    if (raw === "") {
      void ctx.save(null);
      return;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      input.value = num(ctx.value) !== undefined ? String(ctx.value) : "";
      return;
    }
    void ctx.save(n);
  });
}

export function currencyCodes(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  let list: string[] = [];
  try {
    list = fn ? fn("currency") : [];
  } catch {
    list = [];
  }
  if (!list.includes("USD")) list = ["USD", ...list];
  return list;
}

/** Row metadata of the `agents.*` and `usage.*` settings. */
export function agentsExtras(): Record<string, RowExtra> {
  const D = S.desc;
  const G = S.groups;
  const A = AGENTS_PAGE;
  const U = USAGE_PAGE;
  const AC = ACCOUNTS_PAGE;
  const pair = (meter: Meter, description: string, group: string): RowExtra => ({
    page: U,
    group,
    kind: "custom",
    description,
    custom: pairControl(meter),
    alsoIds: [`usage.${meter}.crit`],
  });
  const pairHidden = (group: string): RowExtra => ({ page: U, group, kind: "number", when: () => false });
  return {
    "agents.softCap": { page: A, group: G.sessions, kind: "number", min: 1, max: 100, description: D.softCap },
    "agents.maxSessionsPerProject": { page: A, group: G.sessions, kind: "number", min: 1, max: 10000, description: D.maxSessionsPerProject },
    "agents.trashRetentionDays": { page: A, group: G.sessions, kind: "number", min: 1, max: 3650, description: D.trashRetentionDays },
    "agents.autoSettle": { page: A, group: G.sessions, kind: "switch", description: D.autoSettle },
    "agents.gitStatus": { page: A, group: G.sessions, kind: "switch", description: D.gitStatus },
    "agents.notifyNeedsYou": { page: A, group: G.notifications, kind: "switch", description: D.notifyNeedsYou },
    "agents.notifyDone": { page: A, group: G.notifications, kind: "switch", description: D.notifyDone },
    "agents.notifyError": { page: A, group: G.notifications, kind: "switch", description: D.notifyError },
    "agents.doNotDisturb": { page: A, group: G.notifications, kind: "switch", description: D.doNotDisturb },
    "agents.claudeCommand": {
      page: A,
      group: G.launcher,
      kind: "text",
      description: D.claudeCommand,
      placeholder: S.placeholders.claudeCommand,
      approval: approvalPrefix("claudeCommand:"),
    },
    "agents.claudeArgs": {
      page: A,
      group: G.launcher,
      kind: "args",
      description: D.claudeArgs,
      placeholder: S.placeholders.claudeArgs,
      approval: approvalPrefix("claudeArgs:"),
    },
    "agents.hooks.onRunning": { page: A, group: G.hooks, kind: "text", description: D.hookOnRunning, placeholder: S.placeholders.hook, approval: approvalHook },
    "agents.hooks.onWaiting": { page: A, group: G.hooks, kind: "text", description: D.hookOnWaiting, placeholder: S.placeholders.hook, approval: approvalHook },
    "agents.hooks.onDone": { page: A, group: G.hooks, kind: "text", description: D.hookOnDone, placeholder: S.placeholders.hook, approval: approvalHook },
    "agents.hooks.onError": { page: A, group: G.hooks, kind: "text", description: D.hookOnError, placeholder: S.placeholders.hook, approval: approvalHook },

    "agents.accounts.activeAccount": { page: AC, group: G.accounts, kind: "text", description: D.activeAccount, when: () => false },
    "agents.accounts.showAllSessions": { page: AC, group: G.accounts, kind: "switch", description: D.showAllSessions },
    "agents.accounts.shareProjects": { page: AC, group: G.accounts, kind: "switch", description: D.shareProjects },
    "agents.accounts.showOwner": { page: AC, group: G.accounts, kind: "switch", description: D.showOwner },

    "usage.show": { page: U, group: G.card, kind: "switch", description: D.show },
    "usage.pinBottom": { page: U, group: G.card, kind: "switch", description: D.pinBottom },
    "usage.compact": { page: U, group: G.card, kind: "switch", description: D.compact },
    "usage.context.warn": pair("context", D.contextWarn, G.thresholds),
    "usage.context.crit": pairHidden(G.thresholds),
    "usage.fiveHour.warn": pair("fiveHour", D.fiveHourWarn, G.thresholds),
    "usage.fiveHour.crit": pairHidden(G.thresholds),
    "usage.sevenDay.warn": pair("sevenDay", D.sevenDayWarn, G.thresholds),
    "usage.sevenDay.crit": pairHidden(G.thresholds),
    "usage.currency": { page: U, group: G.money, kind: "select", options: currencyCodes(), description: D.currency },
    "usage.fallbackRate": {
      page: U,
      group: G.money,
      kind: "custom",
      description: D.fallbackRate,
      custom: fallbackRateControl,
      when: (get) => get("usage.currency") !== "USD",
    },
  };
}
