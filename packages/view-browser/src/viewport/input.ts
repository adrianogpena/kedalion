import type { ClientMsg } from "@kedalion/contract/browser-protocol";

export type InputMsg = Extract<ClientMsg, { type: "input" }>;
type InputEvent = InputMsg["event"];
export type Mods = { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean };

export interface ModLike {
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export interface BindingLike {
  scope: string;
  bindings: string[][];
}

export const mods = (e: ModLike): Mods => ({ alt: !!e.altKey, ctrl: !!e.ctrlKey, meta: !!e.metaKey, shift: !!e.shiftKey });

export const BUTTONS = ["left", "middle", "right"] as const;

/** The button held in a `MouseEvent.buttons` mask (left 1, right 2, middle 4). */
export function heldButton(buttons: number): "none" | "left" | "middle" | "right" {
  if (buttons & 1) return "left";
  if (buttons & 4) return "middle";
  if (buttons & 2) return "right";
  return "none";
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Maps client coordinates to page CSS pixels: the canvas box scaled to the page size. */
export function toPagePoint(clientX: number, clientY: number, box: Box, size: { w: number; h: number }): { x: number; y: number } {
  const sx = box.width > 0 ? size.w / box.width : 1;
  const sy = box.height > 0 ? size.h / box.height : 1;
  return { x: (clientX - box.left) * sx, y: (clientY - box.top) * sy };
}

export interface KeyLike extends ModLike {
  key: string;
  code?: string;
  repeat?: boolean;
}

export function keyMessage(action: "down" | "up", e: KeyLike): InputMsg {
  return { type: "input", event: { type: "key", action, key: e.key, code: e.code, modifiers: mods(e), repeat: e.repeat } };
}

export interface WheelLike extends ModLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
}

/** Wheel lines count 16 px, pages the page height. `point` is already in page pixels. */
export function wheelMessage(e: WheelLike, point: { x: number; y: number }, pageHeight: number): InputMsg {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  const event: InputEvent = { type: "wheel", x: point.x, y: point.y, deltaX: e.deltaX * k, deltaY: e.deltaY * k, modifiers: mods(e) };
  return { type: "input", event };
}

/** True when the chord is bound to a global or `browser` command, or starts a multi-chord binding of one. */
export function isAppChord(chord: string | undefined, bindings: readonly BindingLike[]): boolean {
  if (!chord) return false;
  return bindings.some((b) => (b.scope === "global" || b.scope === "browser") && b.bindings.some((seq) => seq[0] === chord));
}
