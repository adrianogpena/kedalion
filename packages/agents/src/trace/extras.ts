import { mcpParts, safeUrl } from "./classify";
import type { Notice, Step, StepSubagent, Todo } from "./types";

export const MAX_RESULT = 2000;
export const MAX_PROMPT = 4000;
const MAX_TARGET = 300;
const DENIED = /doesn't want to proceed|tool use was rejected|permission to use .* has been denied|was denied by/i;
const USAGE = {
  tokens: /<(?:subagent_tokens|total_tokens)>(\d+)<|total_tokens:\s*(\d+)/,
  toolUses: /<tool_uses>(\d+)<|tool_uses:\s*(\d+)/,
  durationMs: /<duration_ms>(\d+)<|duration_ms:\s*(\d+)/,
};

const usageOf = (text: string, key: keyof typeof USAGE): number | undefined => {
  const m = USAGE[key].exec(text);
  const v = m?.[1] ?? m?.[2];
  return v === undefined ? undefined : Number(v);
};

const tag = (text: string, name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();

export const isSubagentTool = (name: string) => name === "Agent" || name === "Task";

const quoted = (src: string, key: string): string | undefined => {
  const m = new RegExp(`\\b${key}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`).exec(src);
  return m?.[2]?.replace(/\\(.)/g, "$1").trim() || undefined;
};

/** `name`, `description` and phase titles of a workflow script's `export const meta = {…}` (a pure literal). */
export function workflowMeta(script: string): { name?: string; description?: string; phases: string[] } {
  const start = script.search(/export\s+const\s+meta\s*=\s*\{/);
  if (start < 0) return { phases: [] };
  let depth = 0;
  let end = script.length;
  for (let i = script.indexOf("{", start); i < script.length; i++) {
    const c = script[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    if (depth === 0) {
      end = i + 1;
      break;
    }
  }
  const src = script.slice(start, end);
  const phasesAt = src.search(/\bphases\s*:\s*\[/);
  const head = phasesAt < 0 ? src : src.slice(0, phasesAt);
  const phases = phasesAt < 0 ? [] : [...src.slice(phasesAt).matchAll(/\btitle\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]!.replace(/\\(.)/g, "$1").trim()).filter(Boolean);
  const name = quoted(head, "name");
  const description = quoted(head, "description");
  return { ...(name ? { name } : {}), ...(description ? { description } : {}), phases };
}

/** Write kind of an MCP call: `write` for sql_write, the HTTP method for rest_send POST|PUT|PATCH|DELETE. */
export function mcpWrite(tool: string, input: Record<string, unknown>): string | undefined {
  if (tool === "sql_write") return "write";
  if (tool === "rest_send") {
    const m = typeof input.method === "string" ? input.method.toUpperCase() : "";
    return m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE" ? m : undefined;
  }
  return undefined;
}

const s = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();
const urlish = (v: string) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(v.trim()) ? safeUrl(v.trim()) : v);

function browserLabel(tool: string, rec: Record<string, unknown>): string {
  const t = tool.replace(/^browser_/, "");
  const x = typeof rec.x === "number" ? rec.x : undefined;
  const y = typeof rec.y === "number" ? rec.y : undefined;
  const typed = t === "type" || t === "fill";
  const content = typed ? s(t === "fill" ? (rec.value ?? rec.text) : rec.text) : undefined;
  let target: string | undefined;
  if (!typed && s(rec.text)) target = `"${oneLine(s(rec.text)!)}"`;
  else if (s(rec.label)) target = `"${oneLine(s(rec.label)!)}"`;
  else if (s(rec.selector)) target = oneLine(s(rec.selector)!);
  else if (s(rec.ref)) target = `#${s(rec.ref)}`;
  else if (s(rec.target)) target = oneLine(s(rec.target)!);
  else if (x !== undefined && y !== undefined) target = `(${x}, ${y})`;
  if (t === "wait_for" && (rec.idle === true || rec.idle === "true")) target = "idle";
  if (t === "snapshot" && s(rec.section)) target = s(rec.section);
  if (t === "open" && s(rec.url)) target = urlish(s(rec.url)!);
  if (!target) target = firstString(rec);
  const tail = content !== undefined ? ` ← ${content.length} chars` : "";
  return target ? `${tool}(${target}${tail})` : `${tool}${tail}`;
}

function firstString(rec: Record<string, unknown>): string | undefined {
  for (const v of Object.values(rec)) if (typeof v === "string" && v.trim()) return urlish(oneLine(v));
  return undefined;
}

/** The readable label of an MCP call: the useful argument, not the raw JSON. */
export function mcpLabel(name: string, input: unknown): string {
  const parts = mcpParts(name);
  if (!parts) return name;
  const rec = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const tool = parts.tool;
  const ns = s(rec.namespace);
  switch (tool) {
    case "sql_run":
    case "sql_write":
    case "sql_explain": {
      const sql = s(rec.sql) ?? s(rec.query) ?? s(rec.statement);
      if (sql) return `${tool}(${sql.trim().split("\n")[0]!.trim()})`;
      break;
    }
    case "rest_send": {
      const url = s(rec.url);
      if (url) return `${tool}(${(s(rec.method) ?? "GET").toUpperCase()} ${safeUrl(url)})`;
      break;
    }
    case "kube_get": {
      const kind = s(rec.kind) ?? s(rec.resource);
      if (kind) return `${tool}(${kind}${ns ? ` -n ${ns}` : ""})`;
      break;
    }
    case "kube_logs": {
      const pod = s(rec.pod);
      if (pod) return `${tool}(${pod}${ns ? ` -n ${ns}` : ""}${typeof rec.tail === "number" ? ` (tail ${rec.tail})` : ""})`;
      break;
    }
    default:
  }
  if (parts.server === "kedalion-browser" || tool.startsWith("browser_")) return browserLabel(tool, rec);
  const first = firstString(rec);
  return first ? `${tool}(${first})` : `${tool} (no input)`;
}

/** Step fields only a tool's input carries: todo list, launched subagent, web target, MCP server and write kind. */
export function inputExtras(name: string, input: unknown): Partial<Step> {
  const rec = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const mcp = mcpParts(name);
  if (mcp) {
    const write = mcpWrite(mcp.tool, rec);
    return { server: mcp.server, ...(write ? { write } : {}) };
  }
  if (name === "TodoWrite" && Array.isArray(rec.todos)) {
    const todos = (rec.todos as Array<Record<string, unknown>>).flatMap((x): Todo[] => {
      const content = s(x?.content) ?? s(x?.subject);
      const status = x?.status === "completed" || x?.status === "in_progress" ? x.status : "pending";
      return content ? [{ content, status }] : [];
    });
    return { todos };
  }
  if (isSubagentTool(name)) {
    const prompt = s(rec.prompt);
    const sub: StepSubagent = {
      ...(s(rec.subagent_type) ? { type: s(rec.subagent_type) } : {}),
      ...(s(rec.description) ? { description: s(rec.description) } : {}),
      ...(s(rec.model) ? { model: s(rec.model) } : {}),
      ...(prompt ? { prompt: prompt.slice(0, MAX_PROMPT) } : {}),
      ...(rec.run_in_background === true ? { background: true } : {}),
    };
    return { subagent: sub };
  }
  if (name === "Workflow") {
    const meta = workflowMeta(s(rec.script) ?? "");
    const saved = s(rec.name) ?? (s(rec.scriptPath) ? /([^/\\]+?)(?:-wf_[\w-]+)?\.js$/.exec(s(rec.scriptPath)!)?.[1] : undefined);
    const wfName = meta.name ?? saved;
    return {
      subagent: {
        type: "workflow",
        background: true,
        ...(meta.description ? { description: meta.description } : wfName ? { description: wfName } : {}),
        workflow: { ...(wfName ? { name: wfName } : {}), ...(meta.phases.length > 0 ? { phases: meta.phases } : {}) },
      },
    };
  }
  if (name === "WebFetch" || name === "WebSearch") {
    const target = s(rec.url) ?? s(rec.query);
    return target ? { target: target.slice(0, MAX_TARGET) } : {};
  }
  return {};
}

/** Fields a tool result adds: Bash exit code, permission denial, subagent outcome. */
export function resultExtras(step: Step, text: string, err: boolean, toolUseResult?: unknown): void {
  const tur = toolUseResult && typeof toolUseResult === "object" ? (toolUseResult as Record<string, unknown>) : {};
  const id = (v: unknown) => (typeof v === "string" && /^[\w-]{1,80}$/.test(v) ? v : undefined);
  if (step.subagent) {
    const agentId = id(tur.agentId);
    if (agentId) step.subagent.agentId = agentId;
    if (step.subagent.workflow) {
      const runId = id(tur.runId) ?? /Run ID: (wf_[\w-]+)/.exec(text)?.[1];
      if (runId) step.subagent.workflow.runId = runId;
      if (!step.subagent.workflow.name && typeof tur.workflowName === "string" && tur.workflowName) step.subagent.workflow.name = tur.workflowName;
    }
  }
  if (step.tool === "Bash" && err) {
    const m = /Exit code (\d+)/.exec(text);
    if (m) step.exitCode = Number(m[1]);
  }
  if (err && DENIED.test(text)) step.marker = "denied";
  if (step.subagent && !step.subagent.workflow) {
    const sub = step.subagent;
    sub.result = text.slice(0, MAX_RESULT);
    if (/output_file:/.test(text)) sub.background = true;
    const tokens = usageOf(text, "tokens");
    const toolUses = usageOf(text, "toolUses");
    const durationMs = usageOf(text, "durationMs");
    if (tokens !== undefined) sub.tokens = tokens;
    if (toolUses !== undefined) sub.toolUses = toolUses;
    if (durationMs !== undefined) sub.durationMs = durationMs;
  }
}

/** Size in KB of the images in an MCP tool result's content blocks (base64 data), or undefined when it holds none. */
export function shotKbOf(content: unknown): number | undefined {
  if (!Array.isArray(content)) return undefined;
  let bytes = 0;
  let found = false;
  for (const b of content as Array<Record<string, unknown>>) {
    if (b?.type !== "image") continue;
    found = true;
    const src = b.source && typeof b.source === "object" ? (b.source as Record<string, unknown>) : b;
    const data = typeof src.data === "string" ? src.data : "";
    bytes += Math.floor((data.length * 3) / 4);
  }
  return found ? Math.max(1, Math.round(bytes / 1024)) : undefined;
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The first image of the result of `toolUseId` in a transcript's text, as a `data:` URL. */
export function shotUrlOf(jsonl: string, toolUseId: string): string | undefined {
  for (const line of jsonl.split("\n")) {
    if (!line.includes(toolUseId)) continue;
    let content: unknown;
    try {
      content = JSON.parse(line)?.message?.content;
    } catch {
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const result of content as Array<Record<string, unknown>>) {
      if (result?.type !== "tool_result" || result.tool_use_id !== toolUseId || !Array.isArray(result.content)) continue;
      for (const b of result.content as Array<Record<string, unknown>>) {
        if (b?.type !== "image") continue;
        const src = (b.source && typeof b.source === "object" ? b.source : b) as Record<string, unknown>;
        const type = src.media_type ?? src.mimeType;
        if (typeof src.data === "string" && typeof type === "string" && IMAGE_TYPES.has(type)) return `data:${type};base64,${src.data}`;
      }
    }
  }
  return undefined;
}

/** Marker of a user entry the person did not type as a prompt. */
export function userMarker(text: string): Step["marker"] {
  if (text.startsWith("[Request interrupted by user")) return "interrupt";
  if (text.startsWith("This session is being continued from a previous")) return "continued";
  return undefined;
}

/** The background agent a `<task-notification>` turn reports on. */
export function noticeOf(text: string): Notice | undefined {
  if (!text.includes("<task-notification>")) return undefined;
  const toolUseId = tag(text, "tool-use-id");
  if (!toolUseId) return undefined;
  const status = tag(text, "status");
  const summary = tag(text, "summary");
  const tokens = usageOf(text, "tokens");
  const toolUses = usageOf(text, "toolUses");
  const durationMs = usageOf(text, "durationMs");
  const result = tag(text, "result");
  return { toolUseId, ...(status ? { status } : {}), ...(summary ? { summary } : {}), ...(result ? { result: result.slice(0, MAX_RESULT) } : {}), ...(tokens !== undefined ? { tokens } : {}), ...(toolUses !== undefined ? { toolUses } : {}), ...(durationMs !== undefined ? { durationMs } : {}) };
}
