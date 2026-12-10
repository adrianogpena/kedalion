import type { CdpSession } from "@kedalion/cdp";
import { callKd } from "../../ext/g6";
import { type Effect, formatEffect } from "../../ext/g7";
import type { BrowserService, TabRecord } from "../../types";
import { sleep } from "../common/session";

const SETTLE_MS = 350;
const SLICE_MS = 50;

/** Multiset difference of two text lists (order kept). */
export function diffTexts(before: string[], after: string[]): { appeared: string[]; disappeared: string[] } {
  const minus = (a: string[], b: string[]): string[] => {
    const counts = new Map<string, number>();
    for (const t of b) counts.set(t, (counts.get(t) ?? 0) + 1);
    return a.filter((t) => {
      const n = counts.get(t) ?? 0;
      if (n > 0) {
        counts.set(t, n - 1);
        return false;
      }
      return true;
    });
  };
  return { appeared: minus(after, before), disappeared: minus(before, after) };
}

const lastId = (list: { id: number }[]): number => list.reduce((m, e) => Math.max(m, e.id), 0);

const texts = async (session: CdpSession): Promise<string[] | undefined> => {
  try {
    return (await callKd<string[]>(session, "kd.texts()")) ?? [];
  } catch {
    return undefined;
  }
};

function parseFocus(s: string): { desc: string; value: string } | undefined {
  if (!s) return undefined;
  const m = /^([\s\S]*) = "([\s\S]*)"$/.exec(s);
  return m ? { desc: m[1]!, value: m[2]! } : { desc: s, value: "" };
}

/** Runs `action` (returns the head line), waits 350 ms (or until a dialog opens), then adds the effect lines. */
export async function withEffect(service: BrowserService, rec: TabRecord, session: CdpSession, action: () => Promise<string>): Promise<string> {
  const events = service.events(rec.id);
  const net0 = events ? lastId(events.network.entries()) : 0;
  const con0 = events ? lastId(events.console.entries()) : 0;
  const tabs0 = new Set(service.list().map((t) => t.id));
  const before = await texts(session);
  const head = await action();
  for (let waited = 0; waited < SETTLE_MS; waited += SLICE_MS) {
    if (service.pendingDialog(rec.id)) break;
    await sleep(SLICE_MS);
  }
  const dialog = service.pendingDialog(rec.id);
  if (dialog) service.notifyWaiting(rec.id, "dialog");
  const active = service.active();
  const opened = service.list().filter((t) => !tabs0.has(t.id));
  let diff = { appeared: [] as string[], disappeared: [] as string[] };
  let focus = "";
  if (!dialog) {
    const after = await texts(session);
    if (before && after) diff = diffTexts(before, after);
    try {
      focus = (await callKd<string>(session, "kd.focusInfo()")) ?? "";
    } catch {
      focus = "";
    }
  }
  const effect: Effect = {
    ...diff,
    requests: events ? events.network.entries().filter((e) => e.id > net0).length : 0,
    consoleErrors: events ? events.console.entries().filter((e) => e.id > con0 && e.level === "error").map((e) => e.text) : [],
    newTabs: opened.map((t) => ({ id: t.id, url: t.url || "(loading)", active: t.id === active })),
  };
  const f = parseFocus(focus);
  if (f) effect.focus = f;
  if (dialog) effect.dialog = { kind: dialog.kind, message: dialog.message.slice(0, 200) };
  return `${head}\n${formatEffect(effect)}`;
}
