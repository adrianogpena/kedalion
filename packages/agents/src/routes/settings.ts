import { z } from "zod";
import { setting, settingsGroup, type GroupShape } from "@kedalion/contract";

function clamped(min: number, max: number, integer = true) {
  return z.number().transform((v) => {
    const n = integer ? Math.round(v) : v;
    return Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
  });
}

const percent = () => clamped(0, 100, false);

const argList = z
  .array(z.string().max(300))
  .max(50);

export const USAGE_DEFAULT_PAIRS = {
  context: { warn: 20, crit: 50 },
  fiveHour: { warn: 50, crit: 80 },
  sevenDay: { warn: 70, crit: 90 },
} as const;

export type UsageMeter = keyof typeof USAGE_DEFAULT_PAIRS;

/** A pair whose crit is not above warn uses its default pair (the limit toasts too). */
export function resolveThresholds(
  meter: UsageMeter,
  pair: { warn: number; crit: number },
): { warn: number; crit: number } {
  return pair.crit > pair.warn ? { warn: pair.warn, crit: pair.crit } : { ...USAGE_DEFAULT_PAIRS[meter] };
}

const METER_LABEL: Record<string, string> = { context: "Context", fiveHour: "Five-hour limit", sevenDay: "Seven-day limit" };

function pairGroup(name: string, meter: UsageMeter) {
  const d = USAGE_DEFAULT_PAIRS[meter];
  const shown = METER_LABEL[name] ?? name;
  return settingsGroup(name, {
    warn: setting(percent(), { label: `${shown} thresholds (%)`, default: d.warn }),
    crit: setting(percent(), { label: `${shown} critical (%)`, default: d.crit }),
  }).prefault({});
}

const hooks = settingsGroup("hooks", {
  onRunning: setting(z.string(), { label: "Hook on running", default: "" }),
  onWaiting: setting(z.string(), { label: "Hook on waiting", default: "" }),
  onDone: setting(z.string(), { label: "Hook on done", default: "" }),
  onError: setting(z.string(), { label: "Hook on error", default: "" }),
}).prefault({});

const accounts = settingsGroup("accounts", {
  activeAccount: setting(z.string(), { label: "Active account", default: "" }),
  showAllSessions: setting(z.boolean(), { label: "Show sessions of all accounts", default: true }),
  shareProjects: setting(z.boolean(), { label: "Share projects between accounts", default: true }),
  showOwner: setting(z.boolean(), { label: "Show the owning account", default: false }),
}).prefault({});

export function agentsSettings(): GroupShape {
  return {
    agents: settingsGroup("agents", {
      softCap: setting(clamped(1, 100), { label: "Soft cap of live sessions", default: 12 }),
      maxSessionsPerProject: setting(clamped(1, 10000), { label: "Sessions per project", default: 5 }),
      trashRetentionDays: setting(clamped(1, 3650), { label: "Trash retention (days)", default: 30 }),
      autoSettle: setting(z.boolean(), { label: "Auto settle", default: true }),
      gitStatus: setting(z.boolean(), { label: "Git status", default: true }),
      notifyNeedsYou: setting(z.boolean(), { label: "Notify when it needs you", default: true }),
      notifyDone: setting(z.boolean(), { label: "Notify when done", default: true }),
      notifyError: setting(z.boolean(), { label: "Notify on error", default: true }),
      doNotDisturb: setting(z.boolean(), { label: "Do not disturb", default: false }),
      hooks,
      claudeCommand: setting(z.string(), { label: "Claude command", default: "" }),
      claudeArgs: setting(argList, { label: "Claude arguments", default: [] as string[] }),
      accounts,
    }),
    usage: settingsGroup("usage", {
      show: setting(z.boolean(), { label: "Show usage", default: true }),
      pinBottom: setting(z.boolean(), { label: "Pin the usage card at the bottom", default: true }),
      compact: setting(z.boolean(), { label: "Compact usage card", default: false }),
      context: pairGroup("context", "context"),
      fiveHour: pairGroup("fiveHour", "fiveHour"),
      sevenDay: pairGroup("sevenDay", "sevenDay"),
      currency: setting(z.string().regex(/^[A-Z]{3}$/), { label: "Display currency", default: "EUR" }),
      fallbackRate: setting(z.number().positive().nullable(), {
        label: "Fallback rate (per 1 USD)",
        default: null as number | null,
      }),
    }),
  };
}
