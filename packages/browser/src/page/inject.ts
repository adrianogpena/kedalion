import type { CdpSession } from "@kedalion/cdp";
import { browserError } from "../ext/g1";
import { PAGE_LIB } from "./page-lib";

export const KD_TIMEOUT_MS = 10_000;

/** Registers the library for every new document of the tab; returns the script identifier. */
export async function installPageLib(session: CdpSession): Promise<string> {
  let id: string | undefined;
  try {
    const r = await session.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_LIB, runImmediately: true });
    id = r?.identifier;
  } catch {
    const r = await session.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_LIB });
    id = r?.identifier;
    await session.send("Runtime.evaluate", { expression: PAGE_LIB }).catch(() => undefined);
  }
  return String(id ?? "");
}

export function kdExpression(body: string): string {
  return `(async () => { const kd = ${PAGE_LIB}; const v = await (${body}); return v === undefined ? 'null' : JSON.stringify(v); })()`;
}

/** Evaluates `body` with `kd` bound to the library; JSON round trip of the value. */
export async function callKd<T>(session: CdpSession, body: string, opts: { timeoutMs?: number; frameContextId?: number } = {}): Promise<T> {
  const ms = opts.timeoutMs ?? KD_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(browserError("timeout", `The page did not answer within ${ms / 1000}s (it may be busy or paused at a breakpoint)`)),
      ms,
    );
  });
  try {
    const params: Record<string, unknown> = {
      expression: kdExpression(body),
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      replMode: true,
      generatePreview: true,
    };
    if (opts.frameContextId !== undefined) params.contextId = opts.frameContextId;
    const r: any = await Promise.race([session.send("Runtime.evaluate", params), timeout]);
    if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "Error"));
    const value = r?.result?.value;
    return (typeof value === "string" ? JSON.parse(value) : null) as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
