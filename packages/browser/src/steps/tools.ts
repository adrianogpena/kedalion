import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { AnyTool } from "@kedalion/core";
import { z } from "zod";
import { browserError } from "../ext/g1";
import { getBrowserService } from "../holder";
import { ptool } from "../tools/common/tool";
import type { PageToolDeps } from "../types";
import { type Step, type StepLog, stepOf } from "./log";

interface Mark {
  name: string;
  from: number;
}

const marks = new Map<string, Mark[]>();
const keyOf = (launchId: string | null) => launchId ?? "anonymous";

/** Drops the step marks of a caller (launch ended). */
export function clearStepMarks(caller: string): void {
  marks.delete(caller);
}

const stepsOf = (log: StepLog, caller: string): Step[] => log.list(caller).map(stepOf);

function runSteps(steps: Step[], list: Mark[], name: string): Step[] | undefined {
  const mark = list.find((m) => m.name === name);
  if (!mark) return undefined;
  const next = list.filter((m) => m.from > mark.from).reduce((min, m) => Math.min(min, m.from), Number.POSITIVE_INFINITY);
  return steps.filter((s) => s.n >= mark.from && s.n < next);
}

export function renderStepLine(s: Step): string {
  const req = s.requests.length ? ` req:${s.requests.length}` : "";
  const cons = s.consoleErrors ? ` consoleErrors:${s.consoleErrors}` : "";
  return `#${s.n} ${s.tool}${s.args ? ` ${s.args}` : ""} ${s.ok ? "ok" : "ERROR"} ${s.ms}ms${req}${cons} -> ${s.text}`;
}

const sameCall = (a: Step, b: Step) => a.tool === b.tool && a.args === b.args;

export function diffRuns(a: readonly Step[], b: readonly Step[]): string {
  const out: string[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const x = a[i];
    const y = b[i];
    const label = `step ${i + 1}`;
    if (!x && y) {
      out.push(`${label}: only in b: ${y.tool} ${y.args}`);
      continue;
    }
    if (x && !y) {
      out.push(`${label}: only in a: ${x.tool} ${x.args}`);
      continue;
    }
    if (!x || !y) continue;
    if (!sameCall(x, y)) {
      out.push(`${label}: different call: a=${x.tool} ${x.args} | b=${y.tool} ${y.args}`);
      continue;
    }
    const diffs: string[] = [];
    if (x.ok !== y.ok) diffs.push(`ok a=${x.ok} b=${y.ok}`);
    else if (x.text !== y.text) diffs.push(`result a="${x.text}" b="${y.text}"`);
    if (x.consoleErrors !== y.consoleErrors) diffs.push(`console errors a=${x.consoleErrors} b=${y.consoleErrors}`);
    for (const r of x.requests.filter((r) => !y.requests.includes(r))) diffs.push(`request only in a: ${r}`);
    for (const r of y.requests.filter((r) => !x.requests.includes(r))) diffs.push(`request only in b: ${r}`);
    if (diffs.length) out.push(`${label} (${x.tool} ${x.args}): ${diffs.join("; ")}`);
  }
  return out.length ? out.join("\n") : `No differences in ${max} step${max === 1 ? "" : "s"}.`;
}

export function renderSteps(steps: readonly Step[], format: "json" | "md"): string {
  if (format === "json") {
    return JSON.stringify(
      steps.map((s) => ({ n: s.n, tool: s.tool, args: s.args, ok: s.ok, ms: s.ms, at: new Date(s.at).toISOString(), result: s.text, requests: s.requests, consoleErrors: s.consoleErrors })),
      null,
      2,
    );
  }
  const lines = ["# Browser steps", ""];
  for (const s of steps) {
    lines.push(
      `## ${s.n}. ${s.tool}${s.args ? ` ${s.args}` : ""}`,
      "",
      `- ${s.ok ? "ok" : "error"}, ${s.ms}ms, ${new Date(s.at).toISOString()}, console errors: ${s.consoleErrors}`,
      `- result: ${s.text}`,
    );
    for (const r of s.requests) lines.push(`- request: ${r}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** browser_steps, browser_steps_mark, browser_steps_diff, browser_steps_export. */
export function createStepsTools(log: StepLog, deps: PageToolDeps): AnyTool[] {
  const writes = { readOnlyHint: false } as const;
  return [
    ptool({
      name: "browser_steps",
      title: "Browser steps",
      description:
        "The recorded log of browser tool calls of this session (tool, args, ok/error, time, requests started, console errors), newest last.",
      input: z.object({
        limit: z.number().int().min(1).optional().describe("Newest N steps, default 30."),
        clear: z.boolean().optional().describe("Clear the log (and the named runs) after listing."),
      }),
      annotations: { readOnlyHint: false },
      handler(ctx, a) {
        const caller = keyOf(ctx.caller.launchId);
        const steps = stepsOf(log, caller).slice(-(a.limit ?? 30));
        const text = steps.length ? steps.map(renderStepLine).join("\n") : "No steps recorded.";
        if (a.clear) {
          log.clear(caller);
          marks.delete(caller);
        }
        return { text, hint: "Pass a smaller limit." };
      },
    }),
    ptool({
      name: "browser_steps_mark",
      title: "Mark a step run",
      description: "Start a named run: the steps from now until the next browser_steps_mark belong to it. Compare two runs with browser_steps_diff.",
      input: z.object({ name: z.string().min(1) }),
      annotations: writes,
      handler(ctx, a) {
        const caller = keyOf(ctx.caller.launchId);
        const list = (marks.get(caller) ?? []).filter((m) => m.name !== a.name);
        list.push({ name: a.name, from: log.lastN(caller) + 1 });
        marks.set(caller, list);
        return `Run ${a.name} started.`;
      },
    }),
    ptool({
      name: "browser_steps_export",
      title: "Export browser steps",
      description:
        "Save the step log as json or md in the Downloads folder (or to path inside Downloads, .json or .md, never overwriting); returns the path.",
      input: z.object({
        format: z.enum(["json", "md"]).optional(),
        path: z.string().optional().describe("Target file inside Downloads (.json or .md, must not exist); default a new file there."),
        run: z.string().optional().describe("Only the steps of this named run."),
      }),
      annotations: writes,
      async handler(ctx, a) {
        const caller = keyOf(ctx.caller.launchId);
        const steps = stepsOf(log, caller);
        const picked = a.run ? runSteps(steps, marks.get(caller) ?? [], a.run) : steps;
        if (!picked) throw browserError("not_found", `No run named ${a.run}.`);
        const format = a.format === "md" ? "md" : "json";
        const stamp = new Date(deps.now()).toISOString().replace(/[:.]/g, "-");
        const downloads = resolve(getBrowserService().downloadsDir());
        const path = resolve(downloads, a.path ?? `kedalion-steps-${stamp}.${format}`);
        if (!path.startsWith(downloads + sep)) throw browserError("invalid_args", "path must be inside the Downloads folder.");
        if (!/\.(json|md)$/i.test(path)) throw browserError("invalid_args", "path must end in .json or .md.");
        const asMd = /\.md$/i.test(path);
        await mkdir(dirname(path), { recursive: true });
        try {
          await writeFile(path, renderSteps(picked, asMd ? "md" : "json"), { flag: "wx" });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") throw browserError("exists", `${path} already exists.`);
          throw e;
        }
        return `Saved ${picked.length} steps to ${path}`;
      },
    }),
    ptool({
      name: "browser_steps_diff",
      title: "Compare step runs",
      description: "Compare two named runs (browser_steps_mark) step by step: differing results, console errors and requests.",
      input: z.object({ a: z.string().min(1).describe("Name of the first run."), b: z.string().min(1).describe("Name of the second run.") }),
      annotations: writes,
      handler(ctx, a) {
        const caller = keyOf(ctx.caller.launchId);
        const steps = stepsOf(log, caller);
        const list = marks.get(caller) ?? [];
        const x = runSteps(steps, list, a.a);
        const y = runSteps(steps, list, a.b);
        if (!x) throw browserError("not_found", `No run named ${a.a}.`);
        if (!y) throw browserError("not_found", `No run named ${a.b}.`);
        return { text: diffRuns(x, y), hint: "Compare shorter runs." };
      },
    }),
  ];
}
