import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { AppError, tool } from "@kedalion/contract";
import type { ToolCtx } from "@kedalion/mcp";
import { z } from "zod";
import { assert } from "./assert";
import { bodyStore, shownText, viewBody } from "./body-store";
import { send, type HttpCtx } from "./execute";
import { HTTP_METHODS, type HttpRequest } from "./request";
import { referencedNames } from "./resolve";

const DEFAULT_BODY = 6000;
const SHOWN_HEADERS = ["content-type", "location", "www-authenticate", "retry-after", "etag", "x-request-id", "content-disposition"];

const invalid = (code: string, message: string) => new AppError("invalid", code, message);
const pairs = (v: Record<string, unknown> | undefined): Array<[string, string]> => Object.entries(v ?? {}).map(([k, x]) => [k, String(x)]);
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

async function checkSaveTo(path: string): Promise<void> {
  if (!isAbsolute(path)) throw invalid("invalid_args", `Pass an absolute path, not ${path}`);
  if (await stat(path).then(() => true, () => false)) throw invalid("invalid_args", `${path} already exists; pass a new path`);
}

async function saveBytes(path: string, bytes: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.kd-tmp`;
  try {
    await writeFile(tmp, bytes);
    await rename(tmp, path);
  } catch (e) {
    throw new AppError("internal", "save_failed", `Could not write ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const VIEW_SHAPE = {
  select: z.string().optional().describe("JSON path of the body to return, e.g. $.items[0].id (body must be JSON)."),
  grep: z.string().optional().describe("Return only lines containing this text (case-insensitive), with one line of context."),
  offset: z.number().optional().describe("Start character of the returned window (default 0)."),
  limit: z.number().optional().describe(`Window size in characters (default ${DEFAULT_BODY}, 100-20000).`),
};

const sendInput = z.object({
  url: z.string().describe("Full URL, may contain {{variables}}."),
  method: z.string().optional().describe(`${HTTP_METHODS.join(", ")} (any case). Default GET.`),
  headers: z.record(z.string(), z.unknown()).optional().describe("Request headers, name to value. Content-Type: application/json is added for a body that starts with { or [."),
  query: z.record(z.string(), z.unknown()).optional().describe("Query parameters, appended to the URL and encoded."),
  body: z.string().optional().describe("Raw request body (not for GET/HEAD)."),
  form: z.record(z.string(), z.unknown()).optional().describe("Fields of a urlencoded form body (instead of body)."),
  environment: z.string().optional().describe("Environment name or id from data_sources. Required when the request uses {{variables}}: use the one the user or the session context named, otherwise ask the user, never choose."),
  vars: z.record(z.string(), z.unknown()).optional().describe("Extra variables for {{name}}; they win over the environment."),
  timeoutMs: z.number().optional().describe("Default 60000, 1000 to 300000."),
  insecure: z.boolean().optional().describe("Skip TLS certificate checks (default false)."),
  followRedirects: z.boolean().optional().describe("Default true."),
  allHeaders: z.boolean().optional().describe("Show every response header, not only the key ones."),
  expectStatus: z.string().optional().describe("Expected status: 200, 2xx, or a list like 200,201."),
  expectBody: z.string().optional().describe("Text the body must contain."),
  expectJson: z.record(z.string(), z.unknown()).optional().describe('JSON path to expected value (compared as text), e.g. {"$.status": "ok", "$.items[0].id": "7"}.'),
  ...VIEW_SHAPE,
  saveTo: z.string().optional().describe("Absolute path of a new file to save the whole body to (after select and grep)."),
});

export const restSend = tool<ToolCtx, typeof sendInput>({
  name: "rest_send",
  title: "Send HTTP request",
  description: `Send one HTTP request from the Kedalion server and return the status line, timing, key headers and the body (JSON re-indented, cut to ${DEFAULT_BODY} chars with the command to read the rest). {{name}} in the url, headers, body and form is replaced from the chosen environment (secret values are used but never shown, and only sent to the environment's hosts), plus {{$uuid}}, {{$timestamp}}, {{$isoTimestamp}}, {{$randomInt}}. Requests to Kedalion's own address are refused. Set expectStatus/expectBody/expectJson to turn it into a test: the result ends with ASSERT PASS or ASSERT FAIL and a failure is returned as an error. Use saveTo to save a long or binary body to a file.`,
  input: sendInput,
  annotations: { readOnlyHint: false, openWorldHint: true },
  async handler(ctx, a) {
    const method = (a.method ?? "GET").toUpperCase();
    if (!(HTTP_METHODS as readonly string[]).includes(method)) {
      throw invalid("invalid_args", `Unknown method ${method}. Use ${HTTP_METHODS.join(", ")}.`);
    }
    let url = a.url;
    const query = pairs(a.query);
    if (query.length) url += `${url.includes("?") ? "&" : "?"}${query.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`;
    const headers = pairs(a.headers);
    const form = pairs(a.form);
    const request: HttpRequest = { method, url, headers };
    if (form.length) {
      request.bodyKind = "form";
      request.form = form;
    } else if (typeof a.body === "string") {
      request.body = a.body;
      if (/^\s*[[{]/.test(a.body) && !headers.some(([k]) => k.toLowerCase() === "content-type")) headers.push(["Content-Type", "application/json"]);
    }
    if (a.timeoutMs !== undefined) request.timeoutMs = a.timeoutMs;
    if (a.insecure !== undefined) request.insecure = a.insecure;
    if (a.followRedirects !== undefined) request.followRedirects = a.followRedirects;

    const vars = Object.fromEntries(pairs(a.vars));
    const data = ctx.mctx.ctx.stores.data;
    const environment = a.environment?.trim() ?? "";
    if (!environment) {
      const text = [url, ...headers.map(([, v]) => v), ...form.map(([, v]) => v), typeof request.body === "string" ? request.body : ""].join("\n");
      const open = [...new Set(referencedNames(text))].filter((n) => !n.startsWith("$") && !Object.hasOwn(vars, n));
      if (open.length) {
        const saved = data?.environments.list().map((e) => e.name).join(", ") || "none";
        throw invalid(
          "no_environment",
          `The request uses ${open.map((n) => `{{${n}}}`).join(", ")} but no environment was given. Ask the user which environment to use; do not choose one. Saved: ${saved}`,
        );
      }
    }
    const saveTo = a.saveTo?.trim();
    if (saveTo) await checkSaveTo(saveTo);

    const res = await send(request, {
      ctx: ctx.mctx.ctx as unknown as HttpCtx,
      environment: environment || undefined,
      vars,
      signal: ctx.signal,
      client: "mcp",
      caller: ctx.caller.launchId ?? "anonymous",
    });
    const text = res.text;
    const lines = [`${res.status} ${res.statusText}  ${res.totalMs} ms  ${size(res.size)}${res.truncated ? " (cut at the size limit)" : ""}  ${method} ${res.url}${res.redirected ? " (redirected)" : ""}`];
    const shown = a.allHeaders === true ? res.headers : res.headers.filter(([k]) => SHOWN_HEADERS.includes(k.toLowerCase()));
    if (shown.length) lines.push(`headers: ${shown.map(([k, v]) => `${k.toLowerCase()}=${cut(v, 150)}`).join("; ")}`);
    const cookies = res.headers.filter(([k]) => k.toLowerCase() === "set-cookie").length;
    if (cookies && a.allHeaders !== true) lines.push(`set-cookie: ${cookies} (allHeaders=true shows them)`);
    if (text === undefined) {
      if (saveTo) {
        const bytes = bodyStore.get(res.id)?.bytes ?? new Uint8Array(0);
        await saveBytes(saveTo, bytes);
        lines.push(`body saved to ${saveTo} (${size(bytes.length)})`);
      } else lines.push(`body: binary, ${size(res.size)}; not shown`);
    } else if (text === "") lines.push("body: empty");
    else if (saveTo) {
      const content = a.select || a.grep ? shownText(text, res.contentType, a) : text;
      await saveBytes(saveTo, content);
      lines.push(`body saved to ${saveTo} (${size(new TextEncoder().encode(content).length)})`);
    } else {
      const v = viewBody(text, res.contentType, { select: a.select, grep: a.grep, offset: a.offset, limit: a.limit });
      lines.push(`body${v.total > v.end ? ` (chars ${v.start}-${v.end} of ${v.total}; rest: rest_body id=${res.id} offset=${v.end})` : ""}:`, v.out);
    }
    const result = assert(a, res, text);
    if (result.line) lines.push(result.line);
    const out = lines.filter((l) => l !== "").join("\n");
    if (result.failed.length) throw new AppError("invalid", "assert_failed", out);
    return { text: out, hint: `Use select, grep or rest_body id=${res.id}.` };
  },
});

const bodyInput = z.object({
  id: z.string().describe("The response id printed by rest_send."),
  ...VIEW_SHAPE,
});

export const restBody = tool<ToolCtx, typeof bodyInput>({
  name: "rest_body",
  title: "HTTP response body",
  description: "Read more of a response that rest_send cut, by the id it printed: a window (offset, limit), a JSON path (select) or matching lines (grep). Responses are kept for 30 minutes.",
  input: bodyInput,
  annotations: { readOnlyHint: true, idempotentHint: true },
  handler(_ctx, a) {
    const kept = bodyStore.get(a.id, { select: a.select, grep: a.grep, offset: a.offset, limit: a.limit });
    if (!kept) {
      throw new AppError("notfound", "body_expired", "That response is no longer kept (stored responses expire after 30 minutes or when the store is full). Send the request again.");
    }
    if (!kept.view) {
      throw invalid("binary_body", `Binary body (${size(kept.bytes.length)}, ${kept.contentType || "unknown type"}); it cannot be shown.`);
    }
    const v = kept.view;
    const head = v.total > v.end || v.start > 0 ? `chars ${v.start}-${v.end} of ${v.total}${v.total > v.end ? `; next offset=${v.end}` : ""}\n` : "";
    return { text: `${head}${v.out}`, hint: "Lower limit." };
  },
});

/** The tools of the `http` module (`rest_send`, `rest_body`). */
export const httpTools = [restSend, restBody];
