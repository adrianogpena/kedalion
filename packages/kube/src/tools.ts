import { AppError, select, tool } from "@kedalion/contract";
import type { ToolCtx } from "@kedalion/mcp";
import { z } from "zod";
import { checkSaveTo, grepLines, saveFile } from "./format";
import { apiResourceNames, kubectl, listNames } from "./runner";
import {
  CONTEXT_RE, FIELD_SELECTOR_RE, KIND_RE, NAMESPACE_RE, NAME_RE, POD_RE, SECRET_KIND_RE, SELECTOR_RE, SINCE_RE,
  clamp, closest, invalid, need, optional,
} from "./validate";

const LOG_TIMEOUT_MS = 30_000;
const SAVE_TIMEOUT_MS = 55_000;
const ANNOTATION = "kubectl.kubernetes.io/last-applied-configuration";

const contextArg = z.string().optional().describe("kubectl context. Use the one the user or the session context named; otherwise ask the user.");
const namespaceArg = z.string().optional().describe("Namespace. Use the one the user or the session context named; otherwise ask the user.");

function projectDefault(ctx: ToolCtx): string {
  const d = ctx.caller.projectId ? ctx.mctx.ctx.stores.data?.defaults.forProject(ctx.caller.projectId) : undefined;
  return d?.kubeContext ? ` Project default: ${d.kubeContext}${d.kubeNamespace ? `, namespace ${d.kubeNamespace}` : ""}.` : "";
}

function target(ctx: ToolCtx, args: { context?: string; namespace?: string }) {
  const hint = projectDefault(ctx);
  return {
    context: need(args.context, "context", CONTEXT_RE, hint),
    namespace: need(args.namespace, "namespace", NAMESPACE_RE, hint),
    signal: ctx.signal,
  };
}

/** Adds `Did you mean: ...?` to a failed lookup of a kind, namespace or pod; a failing lookup leaves the error as it is. */
async function suggest(e: unknown, t: { context: string; namespace: string; signal: AbortSignal }, pod?: string): Promise<unknown> {
  if (!(e instanceof AppError) || e.code !== "kubectl_failed") return e;
  let input = "";
  let names: string[] = [];
  try {
    const kind = /the server doesn't have a resource type ["']?([^"'\s]+)/i.exec(e.message);
    const ns = /namespaces ["']([^"']+)["'] not found/i.exec(e.message);
    if (kind) {
      input = kind[1]!;
      names = [...new Set((await apiResourceNames(t.context, t.signal)).flatMap((n) => [n, n.split(".")[0]!]))];
    } else if (ns) {
      input = ns[1]!;
      names = await listNames("namespaces", { context: t.context, signal: t.signal });
    } else if (pod && /pods? ["'][^"']*["'] not found/i.test(e.message)) {
      input = pod.replace(/^deployment\//, "");
      names = await listNames("pods", t);
    }
  } catch {
    return e;
  }
  const hits = input ? closest(input, names) : [];
  return hits.length ? new AppError(e.kind, e.code, `${e.message}\nDid you mean: ${hits.join(", ")}?`) : e;
}

const getInput = z.object({
  context: contextArg,
  namespace: namespaceArg,
  kind: z.string().describe("Resource kind, e.g. pods, deployments, configmaps, ingress, events."),
  name: z.string().optional().describe("One object name; omit to list."),
  select: z.string().optional().describe("JSON path into the object (name given only)."),
  selector: z.string().optional().describe("Label selector for a list, e.g. app=foo."),
  fieldSelector: z.string().optional().describe("Field selector for a list, e.g. involvedObject.name=<pod> with kind=events."),
  grep: z.string().optional().describe("Keep only output lines containing this text (one line of context)."),
});

const get = tool<ToolCtx, typeof getInput>({
  name: "kube_get",
  title: "Kube get",
  description: "Read cluster objects (kubectl get). Without `name` lists the kind, one row per object; with `name` returns the object as JSON, trimmed by `select` (path like $.status.phase). Secrets are not served here: use kube_secret.",
  input: getInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, args) {
    const t = target(ctx, args);
    if (SECRET_KIND_RE.test(args.kind.trim())) throw new AppError("invalid", "kube_secret_required", "Use kube_secret for secrets.");
    const kind = need(args.kind, "kind", KIND_RE);
    const name = optional(args.name, "name", NAME_RE);
    const argv = ["get", kind];
    if (name) argv.push(name, "-o", "json");
    else {
      const selector = optional(args.selector, "selector", SELECTOR_RE);
      const fieldSelector = optional(args.fieldSelector, "fieldSelector", FIELD_SELECTOR_RE);
      if (selector) argv.push("-l", selector);
      if (fieldSelector) argv.push("--field-selector", fieldSelector);
      argv.push("-o", "wide");
    }
    let out: string;
    try {
      out = await kubectl(argv, t);
    } catch (e) {
      throw await suggest(e, t);
    }
    const grep = args.grep?.trim();
    if (!name) {
      const text = out.trim();
      return { text: grep ? grepLines(text, grep) || "No matching lines." : text || "No resources found.", hint: "Use selector or grep to narrow." };
    }
    let text = out;
    try {
      const obj = JSON.parse(out) as { metadata?: { managedFields?: unknown; annotations?: Record<string, unknown> } };
      if (obj.metadata) {
        delete obj.metadata.managedFields;
        if (obj.metadata.annotations) delete obj.metadata.annotations[ANNOTATION];
      }
      const path = args.select?.trim();
      let picked: unknown = obj;
      if (path) {
        try {
          picked = select(obj, path);
        } catch (e) {
          throw invalid(e instanceof Error ? e.message : String(e));
        }
      }
      text = picked === undefined ? `Nothing at ${path}.` : typeof picked === "string" ? picked : JSON.stringify(picked, null, 2);
    } catch (e) {
      if (e instanceof AppError) throw e;
    }
    return { text: grep ? grepLines(text, grep) || "No matching lines." : text, hint: "Use select or grep to narrow." };
  },
});

const secretInput = z.object({
  context: contextArg,
  namespace: namespaceArg,
  name: z.string().describe("Secret name."),
  keys: z.array(z.string()).optional().describe("Only these keys (default: all)."),
});

const secret = tool<ToolCtx, typeof secretInput>({
  name: "kube_secret",
  title: "Kube secret",
  description: "Read a Secret and return its keys base64-decoded as `key=value` lines. Use it for test credentials; never repeat the values in summaries or commits. Binary values show as `<binary N bytes>`.",
  input: secretInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, args) {
    const t = target(ctx, args);
    const name = need(args.name, "name", NAME_RE);
    const out = await kubectl(["get", "secret", name, "-o", "json"], t);
    let data: Record<string, string> = {};
    try {
      data = (JSON.parse(out) as { data?: Record<string, string> }).data ?? {};
    } catch {
      throw new AppError("internal", "kubectl_failed", "kubectl returned invalid JSON.");
    }
    const want = args.keys ? new Set(args.keys) : undefined;
    const lines: string[] = [];
    for (const [key, b64] of Object.entries(data)) {
      if (want && !want.has(key)) continue;
      const bytes = Buffer.from(b64, "base64");
      const value = bytes.toString("utf8");
      lines.push(`${key}=${value.includes("�") ? `<binary ${bytes.length} bytes>` : value}`);
    }
    if (want) for (const k of want) if (!(k in data)) lines.push(`${k}: missing (keys: ${Object.keys(data).join(", ") || "none"})`);
    return { text: lines.join("\n") || "The secret has no data.", hint: "Pass keys to fetch fewer values." };
  },
});

const logsInput = z.object({
  context: contextArg,
  namespace: namespaceArg,
  pod: z.string().describe("Pod name, or `deployment/<name>`."),
  container: z.string().optional().describe("Container name."),
  previous: z.boolean().optional().describe("Logs of the previous (crashed) container."),
  tail: z.number().optional().describe("Lines from the end (default 200)."),
  since: z.string().optional().describe("Only lines newer than this, e.g. 90s, 15m, 2h."),
  grep: z.string().optional().describe("Keep only lines containing this text (case-insensitive)."),
  before: z.number().optional().describe("Context lines before each grep match (0-20)."),
  after: z.number().optional().describe("Context lines after each grep match (0-20)."),
  saveTo: z.string().optional().describe("Absolute path of a new file to save all the lines to."),
});

const logs = tool<ToolCtx, typeof logsInput>({
  name: "kube_logs",
  title: "Kube logs",
  description: "Last lines of a pod's logs (all containers unless `container` is given). `tail` default 200, max 2000 (100000 with saveTo). `since` like 15m keeps recent lines; `grep` filters, `before`/`after` add context lines.",
  input: logsInput,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler(ctx, args) {
    const t = target(ctx, args);
    const pod = need(args.pod, "pod", POD_RE);
    const container = optional(args.container, "container", NAME_RE);
    const since = optional(args.since, "since", SINCE_RE);
    const saveTo = args.saveTo?.trim();
    if (saveTo) await checkSaveTo(saveTo);
    const argv = ["logs", pod, `--tail=${clamp(args.tail, 200, 1, saveTo ? 100_000 : 2000)}`];
    if (since) argv.push(`--since=${since}`);
    argv.push(...(container ? ["-c", container] : ["--all-containers=true"]));
    if (args.previous === true) argv.push("--previous");
    let out: string;
    try {
      out = await kubectl(argv, { ...t, timeout: saveTo ? SAVE_TIMEOUT_MS : LOG_TIMEOUT_MS });
    } catch (e) {
      throw await suggest(e, t, pod);
    }
    const text = out.replace(/\n+$/, "");
    if (!text) return "No log lines.";
    if (saveTo) {
      await saveFile(saveTo, `${text}\n`);
      return `Saved ${text.split("\n").length} lines to ${saveTo}`;
    }
    const grep = args.grep?.trim();
    const shown = grep ? grepLines(text, grep, clamp(args.before, 0, 0, 20), clamp(args.after, 0, 0, 20)) || "No matching lines." : text;
    return { text: shown, hint: "Lower tail or use grep." };
  },
});

export const kubeTools = [get, secret, logs];
