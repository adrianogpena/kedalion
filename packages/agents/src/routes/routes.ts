import { z } from "zod";
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import type { AgentsService } from "../ext/g15";

const str = z.string().min(1);
const sessionId = z.strictObject({ sessionId: str });
const none = z.strictObject({});
const reply = z.looseObject({});
const nullableSession = z.strictObject({ sessionId: str.nullable() });
const account = z.strictObject({ account: str });
const agentId = z.string().regex(/^[\w-]{1,80}$/);
const when = z.union([z.string(), z.number()]);
const planKind = z.enum(["subscription", "budget", "both"]);

const treeOps = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("collapse"), key: str, collapsed: z.boolean() }),
  z.strictObject({ op: z.literal("sort"), value: z.enum(["manual", "recent", "actionable"]) }),
  z.strictObject({ op: z.literal("view"), value: z.enum(["normal", "active"]) }),
  z.strictObject({
    op: z.literal("move"),
    kind: z.enum(["folder", "project", "session"]),
    id: str,
    dir: z.union([z.literal(-1), z.literal(1)]),
    displayed: z.array(z.string()),
  }),
  z.strictObject({ op: z.literal("freeze"), node: str, ids: z.array(z.string()) }),
  z.strictObject({ op: z.literal("newSession"), project: str, id: str }),
  z.strictObject({ op: z.literal("folderCreate"), name: z.string() }),
  z.strictObject({ op: z.literal("folderRename"), id: str, name: z.string() }),
  z.strictObject({ op: z.literal("folderDelete"), id: str }),
  z.strictObject({ op: z.literal("moveToFolder"), keys: z.array(str), folder: z.string().optional() }),
]);

const sessionDelete = z
  .strictObject({ id: str.optional(), ids: z.array(str).optional() })
  .refine((v) => (v.id === undefined) !== (v.ids === undefined), { message: "Give id or ids." });

const budgetPut = z.strictObject({
  id: z.union([z.string(), z.number()]).optional(),
  account: z.string(),
  project: z.string().optional(),
  amount: z.number(),
  currency: z.string(),
  period: z.enum(["day", "week", "month"]),
  resetDay: z.number().int().optional(),
  warnAt: z.number().int().optional(),
  critAt: z.number().int().optional(),
});

/** Route name (without the `agents.` prefix) and its input; every one is answered by `AgentsService.action`. */
export const AGENTS_ACTIONS: Record<string, z.ZodType> = {
  prepare: z.strictObject({ account: str, sessionId: str.optional(), dir: str.optional() }),
  "session.stop": sessionId,
  "session.close": sessionId,
  "session.restart": sessionId,
  "session.takeover": sessionId,
  "session.delete": sessionDelete,
  "trash.list": none,
  "trash.restore": z.strictObject({ id: str }),
  "trash.empty": none,
  seen: sessionId,
  unread: sessionId,
  shown: nullableSession,
  preview: nullableSession,
  lastResponse: sessionId,
  "sessionState.patch": z.strictObject({
    id: str,
    pinned: z.enum(["top", "bottom"]).nullable(),
    name: z.string().nullable(),
    archived: z.boolean(),
  }),
  "accounts.list": none,
  "accounts.setActive": z.strictObject({ dir: z.string() }),
  "accounts.prefs.get": none,
  "accounts.prefs.put": z.record(z.string(), z.strictObject({ planKind: planKind.optional() })),
  "accounts.add": z.strictObject({ name: str, share: z.array(z.string()) }),
  "accounts.edit": z.strictObject({ id: str, share: z.array(z.string()).optional() }),
  "accounts.delete": z.strictObject({ id: str }),
  "statusline.status": none,
  "statusline.install": account,
  "statusline.uninstall": account,
  "statusline.prompt": none,
  "statusline.decline": none,
  "budget.list": none,
  "budget.put": budgetPut,
  "budget.delete": z.strictObject({ id: z.union([z.string(), z.number()]) }),
  "calibration.put": z.strictObject({ account: str, actual: z.number(), effectiveFrom: when }),
  "calibration.clear": account,
  "otherUsage.put": z.strictObject({ account: str, amount: z.number(), currency: str, effectiveFrom: when }),
  "otherUsage.clear": account,
  skills: z.strictObject({ folder: str.optional() }),
  trace: sessionId,
  "trace.agent": z.strictObject({ sessionId: str, agentId, runId: str.optional() }),
  "trace.files": sessionId,
  "trace.shot": z.strictObject({ sessionId: str, toolUseId: str, agentId: agentId.optional(), runId: str.optional() }),
  "projects.list": none,
  "projects.add": z.strictObject({ path: str }),
  "projects.remove": z.strictObject({ path: str }),
  "projects.suggestions": none,
  "tree.get": none,
  "tree.patch": treeOps,
};

export const AGENTS_STREAM_ROUTES = ["search"] as const;

export const searchLine = z.strictObject({ sessionId: z.string(), snippet: z.string() });

export function agentsRoutes(service: () => AgentsService): RouteImpl[] {
  const impls: RouteImpl[] = Object.entries(AGENTS_ACTIONS).map(([name, input]) => ({
    def: route({ id: `agents.${name}`, input, output: reply }),
    handler: (body: unknown, ctx: { signal: AbortSignal }) => service().action(name, body, ctx.signal),
  }));
  impls.push({
    def: route({
      id: "agents.search",
      input: z.strictObject({ q: z.string() }),
      output: z.strictObject({}),
      stream: searchLine,
    }),
    handler: (body: unknown, ctx: { signal: AbortSignal }) => service().stream("search", body, ctx.signal),
  });
  return impls;
}
