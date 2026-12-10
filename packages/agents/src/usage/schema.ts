import { z } from "zod";

const planKind = z.enum(["subscription", "budget", "both"]);
const detected = z.enum(["subscription", "budget"]);

export const budgetRowSchema = z.object({
  id: z.string(),
  account: z.string(),
  project: z.string().nullable(),
  amount: z.number(),
  currency: z.string(),
  period: z.enum(["day", "week", "month"]),
  resetDay: z.number(),
  warnAt: z.number(),
  critAt: z.number(),
  spent: z.number().nullable(),
  percent: z.number().nullable(),
  daysLeft: z.number(),
  projection: z.number().nullable(),
  perDayToStay: z.number().nullable(),
  noRate: z.boolean(),
  cycleStart: z.string(),
  cycleEnd: z.string(),
});

export const budgetListSchema = z.object({ budgets: z.array(budgetRowSchema) });

export const budgetPutResultSchema = z.union([z.object({ ok: z.literal(true), id: z.string() }), z.object({ ok: z.literal(false), error: z.literal("invalid") })]);
export const calibrationPutResultSchema = z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.enum(["invalid", "noUsage"]) })]);
export const otherUsagePutResultSchema = z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.literal("invalid") })]);

const totals = z.object({ input: z.number(), output: z.number(), cacheWrite: z.number(), cacheRead: z.number(), usd: z.number() });
const totalsSet = z.object({ today: totals, last7: totals, last30: totals });
const rateLimit = z.object({ percent: z.number(), resetsAt: z.number().nullable() });

export const usageSchema = z.object({
  display: z.object({ currency: z.string(), rate: z.number().nullable(), noRate: z.boolean() }),
  accounts: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      planKind,
      detectedPlanKind: detected.nullable(),
      limits: z.object({ fiveHour: rateLimit.optional(), sevenDay: rateLimit.optional() }),
      latest: z
        .object({
          model: z.string().nullable(),
          effort: z.string().nullable(),
          version: z.string().nullable(),
          contextPercent: z.number().nullable(),
          startupContextPercent: z.number().nullable(),
          cacheState: z.unknown(),
          ageMs: z.number(),
        })
        .nullable(),
      summary: totalsSet,
    }),
  ),
  totals: totalsSet,
  daily: z.array(z.object({ day: z.string(), usd: z.number() })),
  burnPerHour: z.number(),
  top: z.object({
    sessions: z.array(z.object({ account: z.string(), session: z.string(), project: z.string(), usd: z.number() })),
    projects: z.array(z.object({ key: z.string(), label: z.string(), usd: z.number() })),
    models: z.array(z.object({ model: z.string(), usd: z.number() })),
  }),
  spend: z.object({ day: z.number(), month: z.number(), byProject: z.record(z.string(), z.object({ day: z.number(), month: z.number() })) }),
  accountCost: z.record(z.string(), z.object({ today: z.number(), yesterday: z.number() })),
  budgets: z.array(budgetRowSchema),
  calibration: z.array(z.object({ account: z.string(), effectiveFrom: z.string(), factor: z.number() })),
  otherUsage: z.array(z.object({ account: z.string(), effectiveFrom: z.string(), amount: z.number(), currency: z.string() })),
  unpriced: z.object({ tokens: z.number(), models: z.array(z.string()) }),
});
