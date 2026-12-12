// g7: candidates, effect report, eval helpers, frames. Spec: browser.md L34-63 (§ Tool mechanics: frames L41, evaluation L45,
// locators L47-54, actionability, effect report L56-62). Decoders live in ../decoders (node-free).
import type { CdpSession } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import type { FrameRef } from "../types";
import { browserError } from "./g1";

export interface Candidate {
  ref: string;
  desc: string;
  texts: string[];
  href?: string;
}
export type MatchTier = "exact" | "contains";

export const normText = (s: string): string => s.replace(/\s+/g, " ").trim().replace(/\s*[:：]$/, "").toLowerCase();

export const AMBIGUOUS_MAX = 8;

/** Exact tier beats contains tier; an icon link and a text link with the same href count as one hit (only with at most 8 hits). */
export function matchCandidates(query: string, cands: Candidate[]): { tier: MatchTier; hits: Candidate[] } | null {
  const q = normText(query);
  if (!q) return null;
  let tier: MatchTier = "exact";
  let hits = cands.filter((c) => c.texts.some((t) => normText(t) === q));
  if (!hits.length) {
    tier = "contains";
    hits = cands.filter((c) => c.texts.some((t) => normText(t).includes(q)));
  }
  if (!hits.length) return null;
  if (hits.length > 1 && hits.length <= AMBIGUOUS_MAX) {
    const seen = new Set<string>();
    hits = hits.filter((c) => {
      if (!c.href) return true;
      if (seen.has(c.href)) return false;
      seen.add(c.href);
      return true;
    });
  }
  return { tier, hits };
}

export function ambiguousMessage(query: string, tier: MatchTier, hits: { ref: string; desc: string }[]): string {
  const lines = hits.slice(0, AMBIGUOUS_MAX).map((h) => `${h.ref} ${h.desc}`);
  if (hits.length > AMBIGUOUS_MAX) lines.push(`... ${hits.length - AMBIGUOUS_MAX} more`);
  return `"${query}" is ambiguous (${hits.length} ${tier} matches); pass a ref:\n${lines.join("\n")}`;
}
export function notFoundMessage(query: string, scope?: string): string {
  return `No visible element matches "${query}"${scope ? ` inside scope "${scope}"` : ""}. Use browser_snapshot to see what is on the page.`;
}
export const REF_RE = /^e[1-9]\d*$/;
export const isRef = (s: string): boolean => REF_RE.test(s);
export const badRefMessage = (ref: string): string => `Bad ref "${ref}"; refs look like e12.`;
export const unknownRefMessage = (ref: string): string => `Unknown ref ${ref}: refs are reset by browser_snapshot and navigation. Take a new snapshot.`;
export const unknownTargetMessage = (name: string, origin: string): string => `No saved target "${name}" for ${origin}. Use browser_target list.`;
export type NotActionableReason = "not visible" | "still moving" | "outside the viewport" | `covered by ${string}`;
export const notActionableMessage = (desc: string, reason: string, waitedMs: number): string => `${desc} is ${reason} (waited ${waitedMs}ms)`;

export interface Effect {
  focus?: { desc: string; value: string };
  appeared: string[];
  disappeared: string[];
  requests: number;
  consoleErrors: string[];
  newTabs: { id: string; url: string; active: boolean }[];
  dialog?: { kind: string; message: string };
}

const TEXT_CUT = 60;
const TEXT_SHOWN = 6;
const ERROR_CUT = 120;
const ERRORS_SHOWN = 3;
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}...` : t);

function textList(label: string, items: string[]): string | null {
  if (!items.length) return null;
  const shown = items.slice(0, TEXT_SHOWN).map((t) => JSON.stringify(cut(t, TEXT_CUT)));
  return `${label}: ${shown.join(", ")}${items.length > TEXT_SHOWN ? ` (+${items.length - TEXT_SHOWN} more)` : ""}`;
}

/** Lines after the head line, in spec order. */
export function formatEffect(e: Effect): string {
  const lines: (string | null)[] = [];
  lines.push(e.focus ? `Focus: ${e.focus.desc} = "${e.focus.value}"` : null);
  lines.push(textList("Appeared", e.appeared));
  lines.push(textList("Disappeared", e.disappeared));
  lines.push(`Requests started: ${e.requests}`);
  if (e.consoleErrors.length) {
    const counts = new Map<string, number>();
    for (const t of e.consoleErrors) counts.set(t, (counts.get(t) ?? 0) + 1);
    const shown = [...counts].slice(0, ERRORS_SHOWN).map(([t, n]) => `${cut(t, ERROR_CUT)}${n > 1 ? ` x${n}` : ""}`);
    lines.push(`Console errors (${e.consoleErrors.length}): ${shown.join(" | ")}`);
  }
  for (const t of e.newTabs) lines.push(`New tab ${t.id}${t.active ? " (now the active tab)" : ""}: ${t.url}`);
  if (e.dialog) lines.push(`Dialog open: ${e.dialog.kind} "${e.dialog.message}"`);
  return lines.filter((l): l is string => l !== null).join("\n");
}

export const EVAL_TIMEOUT_MS = 10_000;

/** Runs `expression` in the page; returns the raw CDP reply (see describeEval). A hung page fails after `timeoutMs`. */
export async function runtimeEval(
  session: CdpSession,
  expression: string,
  opts: { awaitPromise?: boolean; returnByValue?: boolean; timeoutMs?: number; contextId?: number } = {},
): Promise<unknown> {
  const wait = opts.awaitPromise ?? true;
  const byValue = opts.returnByValue ?? false;
  const timeoutMs = opts.timeoutMs ?? EVAL_TIMEOUT_MS;
  const run = (async () => {
    const first: any = await session.send("Runtime.evaluate", {
      expression,
      awaitPromise: wait,
      returnByValue: wait ? false : byValue,
      generatePreview: true,
      userGesture: true,
      replMode: true,
      ...(opts.contextId !== undefined ? { contextId: opts.contextId } : {}),
    });
    const res = first?.result;
    if (!wait || first?.exceptionDetails || !res) return first;
    if (res.subtype === "promise" && res.objectId) {
      return session.send("Runtime.awaitPromise", { promiseObjectId: res.objectId, returnByValue: byValue, generatePreview: true });
    }
    if (byValue && res.objectId) {
      return session.send("Runtime.callFunctionOn", { objectId: res.objectId, functionDeclaration: "function(){return this}", returnByValue: true });
    }
    return first;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AppError("internal", "timeout", `The page did not answer within ${timeoutMs / 1000}s (it may be busy or paused at a breakpoint)`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    run.catch(() => {});
  }
}

/** The CDP result type of an evaluation; `error` when it threw. */
export function evalType(r: unknown): string {
  const reply = (r ?? {}) as any;
  return reply.exceptionDetails ? "error" : String(reply.result?.type ?? "undefined");
}

export function describeEval(r: unknown): { ok: boolean; text: string; value?: unknown } {
  const reply = (r ?? {}) as any;
  if (reply.exceptionDetails) return { ok: false, text: String(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? "Error") };
  const o = reply.result ?? {};
  const text = o.value !== undefined ? (typeof o.value === "string" ? o.value : JSON.stringify(o.value)) : (o.description ?? o.type ?? "undefined");
  return { ok: true, text: String(text), value: o.value };
}

/** First 10 chars of the host's first label, `…/`, last path segment not starting with `_ctx_`, plus the hash (30 chars). */
export function frameLabel(url: string): string {
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter((x) => x && !x.startsWith("_ctx_"));
    const host = u.host.split(".")[0] ?? "";
    return `${host.slice(0, 10)}…/${seg.at(-1) ?? ""}${u.hash ? u.hash.slice(0, 30) : ""}`;
  } catch {
    return url.length > 60 ? `${url.slice(0, 59)}…` : url;
  }
}

/** 1-based number or URL part; throws not_found / ambiguous with the frame list. */
export function resolveFrame(frames: FrameRef[], ref: string, tabId: string): FrameRef {
  const list = frames.length ? frames.map((f, i) => `${i + 1}. ${frameLabel(f.url)}`).join("\n") : "none";
  const byNumber = /^\d+$/.test(ref) ? frames[Number(ref) - 1] : undefined;
  const hits = byNumber ? [byNumber] : frames.filter((f) => f.url.toLowerCase().includes(ref.toLowerCase()));
  if (hits.length === 1) return hits[0]!;
  if (hits.length === 0) throw browserError("not_found", `No iframe matches "${ref}". Cross-origin iframes of tab ${tabId}:\n${list}`);
  throw browserError("ambiguous", `Several iframes match "${ref}":\n${hits.map((f) => `${frames.indexOf(f) + 1}. ${frameLabel(f.url)}`).join("\n")}`);
}
