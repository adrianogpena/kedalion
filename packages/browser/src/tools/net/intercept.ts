// browser_intercept. Spec: browser.md L133.
import type { InterceptRule } from "@kedalion/cdp";
import { tool } from "@kedalion/contract";
import type { AnyTool } from "@kedalion/core";
import type { ToolCtx } from "@kedalion/mcp/context";
import { z } from "zod";
import { browserError } from "../../ext/g1";
import { getBrowserService } from "../../holder";
import { clampInt, withWarning } from "./util";

export const MAX_RULES = 50;
export const DELAY_MAX = 60_000;
const BODY_CUT = 80;

/** One rule line of browser_intercept list. */
export function ruleLine(r: InterceptRule): string {
  const mock = r.action === "mock" ? `  -> ${r.status ?? 200} ${r.contentType ?? "application/json"} ${(r.body ?? "").slice(0, BODY_CUT)}` : "";
  const delay = r.delayMs ? `  delay ${r.delayMs}ms` : "";
  const headers = r.headers && Object.keys(r.headers).length ? `  headers ${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("; ")}` : "";
  return `${r.id}  ${r.enabled ? "on" : "off"}  ${r.action}  ${r.pattern}${mock}${delay}${headers}  hits ${r.hits ?? 0}`;
}

export function createInterceptTool(): AnyTool {
  return tool<ToolCtx, any>({
    name: "browser_intercept",
    title: "Browser intercept",
    description:
      "Request rules for every tab: block a URL pattern, answer it with a fixed (mock) response, or modify request headers. Actions: list, add, remove (id), clear. A pattern with * matches any text, without * the URL only has to contain it. At most 50 rules; the first enabled rule that matches wins. Profile-wide.",
    input: z.object({
      action: z.enum(["list", "add", "remove", "clear"]),
      pattern: z.string().optional().describe("For add."),
      mode: z.enum(["block", "mock", "modify"]).optional().describe("For add; default block. modify lets the request continue with headers set as request headers."),
      delayMs: z.number().optional().describe("For add: wait this long (max 60000) before answering or continuing the request."),
      headers: z.record(z.string(), z.string()).optional().describe("For add: mock response headers (override the defaults), or request headers to set with mode modify."),
      status: z.number().optional().describe("Mock status, 100..599, default 200."),
      contentType: z.string().optional().describe("Mock content type, default application/json."),
      body: z.string().optional().describe("Mock response body."),
      id: z.string().optional().describe("Rule id, for remove."),
    }),
    annotations: { readOnlyHint: false },
    quitGuard: () => undefined,
    async handler(ctx, a) {
      const svc = getBrowserService();
      await svc.ready();
      const rules = svc.rules();
      switch (a.action) {
        case "list":
          return rules.length ? rules.map(ruleLine).join("\n") : "No rules.";
        case "clear":
          await svc.setRules([]);
          return withWarning("Rules cleared.", svc, ctx);
        case "remove": {
          if (!a.id || !rules.some((r) => r.id === a.id)) throw browserError("invalid_args", "Pass the id of an existing rule (see list).");
          await svc.setRules(rules.filter((r) => r.id !== a.id));
          return withWarning(`Rule ${a.id} removed.`, svc, ctx);
        }
        default: {
          if (!a.pattern) throw browserError("invalid_args", "Pass pattern.");
          if (rules.length >= MAX_RULES) throw browserError("invalid_args", `At most ${MAX_RULES} rules.`);
          const mode = a.mode ?? "block";
          const id = `r${Date.now().toString(36)}${rules.length}`;
          const delayMs = typeof a.delayMs === "number" && Number.isFinite(a.delayMs) ? clampInt(a.delayMs, 0, DELAY_MAX, 0) : 0;
          const headers = a.headers && Object.keys(a.headers).length ? { headers: a.headers as Record<string, string> } : {};
          const common = { id, enabled: true, pattern: a.pattern, ...(delayMs > 0 ? { delayMs } : {}) };
          const rule: InterceptRule =
            mode === "block"
              ? { ...common, action: "block" }
              : mode === "modify"
                ? { ...common, action: "modify", ...headers }
                : { ...common, action: "mock", status: clampInt(a.status, 100, 599, 200), contentType: a.contentType || "application/json", body: a.body ?? "", ...headers };
          await svc.setRules([...rules, rule]);
          return withWarning(`Rule added: ${ruleLine(rule)}`, svc, ctx);
        }
      }
    },
  }) as AnyTool;
}
