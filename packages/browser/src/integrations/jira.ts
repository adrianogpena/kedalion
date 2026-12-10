// jira_attachments. Spec: browser.md L237-239. OLD: view-browser/src/server/mcp/tools-jira.ts.
import { existsSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { CdpSession } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import { z } from "zod";
import { browserError } from "../ext/g1";
import { sanitiseFileName } from "../ext/g4";
import { callerOf, ptool, readyService, resolveTab, withTimeout, writeAtomic } from "../ext/g8";
import type { BrowserService, PageToolDeps, TabRecord } from "../types";
import { hostMatches, keyFromUrl, readIntegrationsConfig } from "./settings";

export interface Attachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
}

export interface Family {
  newest: Attachment;
  older: Attachment[];
}

/** Names of one document across its versions share this key (extension kept: a .docx and its .pdf stay apart). */
export function attachmentFamily(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 ? filename.slice(dot).toLowerCase() : "";
  let base = filename.slice(0, filename.length - ext.length).toLowerCase();
  base = base.replace(/\([0-9a-f]{8}-[0-9a-f-]{27}\)/g, "").replace(/\(\d+\)/g, "");
  base = base.replace(/\s*reviewed.*$/, "").replace(/(?:^|[ _\-.])v\.?\s*\d+(?:[.\-]\d+)*/g, "");
  return `${base.replace(/[^a-z0-9]/g, "")}${ext}`;
}

const newer = (x: Attachment, y: Attachment) => y.created.localeCompare(x.created) || Number(y.id) - Number(x.id);

/** One entry per document family: the newest upload (ties: higher id), with the older ones. Images are never merged. */
export function newestPerFamily(list: Attachment[]): Family[] {
  const groups = new Map<string, Attachment[]>();
  for (const a of list) {
    const key = a.mimeType.startsWith("image/") ? `image:${a.id}` : attachmentFamily(a.filename);
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  return [...groups.values()]
    .map((g) => {
      const sorted = [...g].sort(newer);
      return { newest: sorted[0] as Attachment, older: sorted.slice(1) };
    })
    .sort((x, y) => y.newest.created.localeCompare(x.newest.created));
}

/** Text of word/document.xml inside a .docx (a zip), paragraphs on lines and table cells separated by " | ". */
export function docxText(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const next = p + 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (buf.toString("utf8", p + 46, p + 46 + nameLen) === "word/document.xml") {
      const local = buf.readUInt32LE(p + 42);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      const xml = (method === 0 ? raw : inflateRawSync(raw)).toString("utf8");
      return xml
        .replace(/<\/w:p>\s*<\/w:tc>|<\/w:tc>/g, " | ")
        .replace(/<\/w:tr>/g, "\n")
        .replace(/<\/w:p>|<w:br\s*\/>/g, "\n")
        .replace(/<w:tab\s*\/>/g, "\t")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/ \| *\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    p = next;
  }
  throw new Error("word/document.xml not found: not a .docx");
}

const kb = (n: number) => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);
const MIME_EXT: Record<string, string> = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "text/plain": ".txt" };

/** The API version that answered for an origin (v3 until a 404 says otherwise); in memory only. */
const apiVersion = new Map<string, 2 | 3>();

interface PageReply {
  status: number;
  body?: string;
  data?: string;
}

async function pageFetch(session: CdpSession, expression: string, ms: number, what: string): Promise<PageReply> {
  const r = await withTimeout(session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }), ms, `${what} did not answer within ${Math.round(ms / 1000)} s`);
  if (r?.exceptionDetails) throw browserError("nav_failed", `${what}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "page error"}`);
  return (r?.result?.value ?? { status: 0 }) as PageReply;
}

const jsonFetch = (path: string) => `fetch(${JSON.stringify(path)}, { credentials: 'include' }).then(async (r) => ({ status: r.status, body: r.ok ? await r.text() : '' }))`;
const bytesFetch = (url: string) =>
  `fetch(${JSON.stringify(url)}, { credentials: 'include' }).then(async (r) => { if (!r.ok) return { status: r.status }; const b = await r.blob(); return await new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res({ status: 200, data: String(f.result).split(',')[1] || '' }); f.onerror = () => rej(new Error('read failed')); f.readAsDataURL(b); }); })`;

function numberedPath(dir: string, name: string, taken: Set<string>): string {
  const clean = sanitiseFileName(name).slice(0, 150);
  const ext = extname(clean);
  const base = ext ? clean.slice(0, -ext.length) : clean;
  for (let n = 1; ; n++) {
    const p = join(dir, n === 1 ? clean : `${base}-${n}${ext}`);
    if (!taken.has(p) && !existsSync(p)) {
      taken.add(p);
      return p;
    }
  }
}

function loginHint(pattern: string): string {
  return pattern.trim()
    ? `Open a Jira page (${pattern.trim()}) in the browser first and sign in; this tool uses its session.`
    : "Open a Jira page in the browser first and sign in; this tool uses its session. Set the Jira host pattern in Settings > Browser first.";
}

function pickTab(service: BrowserService, pattern: string, wanted: TabRecord | undefined): TabRecord {
  if (wanted) {
    if (!hostMatches(wanted.url, pattern)) throw browserError("login_required", loginHint(pattern));
    return wanted;
  }
  const tabs = service.list();
  const active = service.active();
  const hit = tabs.find((t) => t.id === active && hostMatches(t.url, pattern)) ?? tabs.find((t) => hostMatches(t.url, pattern));
  if (!hit) throw browserError("login_required", loginHint(pattern));
  return hit;
}

export function createJiraTools(config: () => Record<string, unknown>, _deps: PageToolDeps) {
  return [
    ptool({
      name: "jira_attachments",
      title: "Jira attachments",
      description:
        "Attachments of a Jira issue, using the browser's signed-in Jira session. Without get: lists only the newest upload of each document (versions V.1, V.2, \"(1)\", \"Reviewed\" and copies are folded into one family; all=true lists every file). With get (attachment ids from the list, comma separated): saves just those files under their real names and, for .docx, with text=true also writes a .txt next to it (PDFs and images: open the saved file directly). issue defaults to the key in the Jira tab URL. Never opens a tab: open a Jira page and sign in first.",
      input: z.object({
        issue: z.string().optional().describe("Issue key, e.g. PROJ-123; default the one in the Jira tab URL."),
        all: z.boolean().optional().describe("List every attachment, not only the newest of each document."),
        get: z.string().optional().describe("Attachment ids to save, comma separated."),
        text: z.boolean().optional().describe("With get: also write the text of .docx files to a .txt next to them."),
        dir: z.string().optional().describe("Absolute folder to save into; default <Downloads>/kedalion/jira/<ISSUE>."),
        tab: z.string().optional().describe("A Jira tab id from browser_tabs; default the active (or first) Jira tab."),
      }),
      annotations: { readOnlyHint: false },
      async handler(ctx, a) {
        const cfg = readIntegrationsConfig(config()).jira;
        const service = await readyService();
        const given = a.tab ? await resolveTab(ctx, a.tab, "read", { skipGuard: true }) : undefined;
        if (a.dir !== undefined && !isAbsolute(a.dir)) throw browserError("invalid_args", "dir must be an absolute path");
        const tab = pickTab(service, cfg.hostPattern, given);
        const origin = new URL(tab.url).origin;
        const key = a.issue?.trim() || keyFromUrl(tab.url, cfg.browsePath, cfg.issueKeyPattern);
        if (!key || !new RegExp(cfg.issueKeyPattern).test(key)) throw browserError("invalid_args", "Pass issue (e.g. PROJ-123), or open a /browse/<KEY> page.");
        const session = service.session(tab.id);

        const denied = (path: string, status: number) => {
          service.notifyWaiting(tab.id, "login");
          return browserError("login_required", `Jira ${path.split("?")[0]}: HTTP ${status}`);
        };
        let version = apiVersion.get(origin) ?? 3;
        const issuePath = (v: number) => `/rest/api/${v}/issue/${encodeURIComponent(key)}?fields=attachment`;
        let reply = await pageFetch(session, jsonFetch(issuePath(version)), 20_000, `Jira ${issuePath(version).split("?")[0]}`);
        if (reply.status === 404 && version === 3) {
          version = 2;
          reply = await pageFetch(session, jsonFetch(issuePath(2)), 20_000, `Jira ${issuePath(2).split("?")[0]}`);
          if (reply.status !== 404) apiVersion.set(origin, 2);
        }
        if (reply.status === 401 || reply.status === 403) throw denied(issuePath(version), reply.status);
        if (reply.status === 404) throw browserError("not_found", `Jira did not find ${key}.`);
        if (reply.status < 200 || reply.status >= 300) throw browserError("nav_failed", `Jira ${issuePath(version).split("?")[0]}: HTTP ${reply.status}`);
        let issue: { fields?: { attachment?: Attachment[] } };
        try {
          issue = JSON.parse(reply.body ?? "{}");
        } catch {
          throw browserError("nav_failed", `Jira ${issuePath(version).split("?")[0]}: the answer is not JSON`);
        }
        const all = (issue.fields?.attachment ?? []).map(({ id, filename, mimeType, size, created }) => ({ id: String(id), filename, mimeType, size, created }));
        const ids = (a.get ?? "").split(/[\s,]+/).filter(Boolean);

        if (!ids.length) {
          if (!all.length) return `${key} has no attachments.`;
          const line = (x: Attachment, note = "") =>
            `${x.id}  ${x.created.slice(0, 10)}  ${kb(x.size).padStart(7)}  ${x.mimeType.split("/").pop()?.replace(/^vnd\.openxmlformats-officedocument\.wordprocessingml\.document$/, "docx")}  ${x.filename}${note}`;
          if (a.all === true) {
            const sorted = [...all].sort(newer);
            const dup = (x: Attachment) => sorted.find((y) => y !== x && y.filename === x.filename && y.size === x.size && y.created.slice(0, 16) === x.created.slice(0, 16) && Number(y.id) > Number(x.id));
            return `${key}: ${all.length} attachments\n${sorted.map((x) => line(x, dup(x) ? `  [same file as ${dup(x)?.id}]` : "")).join("\n")}`;
          }
          const fams = newestPerFamily(all);
          const hidden = fams.reduce((n, f) => n + f.older.length, 0);
          return `${key}: ${fams.length} documents (newest version of each)\n${fams.map((f) => line(f.newest, f.older.length ? `  [newest of ${f.older.length + 1}]` : "")).join("\n")}${hidden ? `\n(${hidden} older versions hidden; all=true lists them)` : ""}`;
        }

        const dir = a.dir ?? join(service.downloadsDir(), "kedalion", "jira", sanitiseFileName(key));
        const taken = new Set<string>();
        const lines: string[] = [];
        for (const id of ids) {
          const meta = all.find((x) => x.id === id);
          if (!meta) {
            lines.push(`FAILED ${id}: not an attachment of ${key}`);
            continue;
          }
          try {
            const url = `${origin}/rest/api/${version}/attachment/content/${encodeURIComponent(id)}`;
            const got = await pageFetch(session, bytesFetch(url), 60_000, `Attachment ${id}`);
            if (got.status === 401 || got.status === 403) throw denied(url.slice(origin.length), got.status);
            if (got.status !== 200 || got.data === undefined) throw new Error(`HTTP ${got.status}`);
            const bytes = Buffer.from(got.data, "base64");
            const name = extname(meta.filename) ? meta.filename : `${meta.filename}${MIME_EXT[meta.mimeType] ?? ""}`;
            const file = numberedPath(dir, name, taken);
            await writeAtomic(file, bytes);
            lines.push(`saved ${file} (${meta.mimeType.split("/").pop()}, ${kb(bytes.length)})`);
            if (a.text === true && /\.docx$/i.test(file)) {
              const txt = file.replace(/\.docx$/i, ".txt");
              await writeAtomic(txt, docxText(bytes));
              lines.push(`text  ${txt}`);
            }
          } catch (e) {
            if (e instanceof AppError && e.code === "login_required") throw e;
            lines.push(`FAILED ${id} ${meta.filename}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const warning = service.profileWarning(callerOf(ctx));
        return warning ? `${lines.join("\n")}\n${warning}` : lines.join("\n");
      },
    }),
  ];
}
