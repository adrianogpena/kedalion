import { chooseOption, mapInput, selectAt, type UiInputEvent } from "@kedalion/cdp";
import { AppError } from "@kedalion/contract";
import type { BrowserEvent, BrowserService } from "../types";

const ARM_MENU = "window.__kdMenu = undefined; addEventListener('contextmenu', (e) => { window.__kdMenu = e; }, { capture: true, once: true })";
const MENU_FREE = "(() => { const e = window.__kdMenu; delete window.__kdMenu; return !e?.defaultPrevented; })()";

/** Input that can make the page copy: a click, Enter, Shift+Delete or a copy, cut or Ctrl+Insert chord. */
export function mayCopy(ev: UiInputEvent): boolean {
  if (ev.type === "mouse") return ev.action === "up" && (ev.button ?? "left") === "left";
  if (ev.type !== "key" || ev.action !== "down") return false;
  const m = ev.modifiers ?? {};
  if (ev.key === "Enter" || (ev.key === "Delete" && m.shift)) return true;
  return !!(m.ctrl || m.meta) && !m.alt && ["c", "x", "insert"].includes(ev.key.toLowerCase());
}

/**
 * Sends one input event of a viewer to the active tab. `emit` reaches that viewer only (contextmenu, select).
 * Only viewer input triggers the clipboard read; tool actions never go through here.
 */
export async function handleInput(service: BrowserService, ev: UiInputEvent, emit: (e: BrowserEvent) => void): Promise<void> {
  const tab = service.active();
  if (!tab) return;
  const session = service.session(tab);
  const right = ev.type === "mouse" && ev.button === "right" ? ev.action : undefined;
  if (right === "down") void session.send("Runtime.evaluate", { expression: ARM_MENU }).catch(() => undefined);
  for (const c of mapInput(ev)) await session.send(c.method, c.params);
  if (ev.type === "mouse" && right === "up") {
    const r = await session.send("Runtime.evaluate", { expression: MENU_FREE, returnByValue: true }).catch(() => undefined);
    if (r?.result?.value !== false) emit({ type: "contextmenu", tab, x: ev.x, y: ev.y, info: null });
  }
  if (mayCopy(ev)) service.scheduleClipboardSync();
  if (ev.type === "mouse" && ev.action === "up" && (ev.button ?? "left") === "left") {
    const sel = await selectAt(session, ev.x, ev.y).catch(() => null);
    if (sel && sel.options.length) emit({ type: "select", tab, id: service.rememberSelect(tab, sel.nodeRef), options: sel.options });
  }
}

export async function chooseSelect(service: BrowserService, id: string, value: string): Promise<void> {
  const s = service.takeSelect(id);
  if (!s) throw new AppError("invalid", "badRequest", "Unknown select");
  await chooseOption(service.session(s.tab), s.nodeRef, value);
}

export async function answerDialog(service: BrowserService, tab: string, accept: boolean, text?: string): Promise<void> {
  await service.answerDialog(tab, accept, text);
}
