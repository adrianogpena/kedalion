import type { CdpSession } from "@kedalion/cdp";

export interface ParsedKey {
  key: string;
  code: string;
  vk: number;
  modifiers: number;
  text?: string;
  commands?: string[];
}

const NAMED: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  insert: { key: "Insert", code: "Insert", vk: 45 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
};
for (let n = 1; n <= 12; n++) NAMED[`f${n}`] = { key: `F${n}`, code: `F${n}`, vk: 111 + n };

const MODS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 };
const COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo", y: "redo" };

export const KEY_NAMES: string[] = [...new Set(Object.values(NAMED).map((n) => n.key === " " ? "Space" : n.key)), "a-z", "0-9", "Control", "Shift", "Alt", "Meta"];

/** `Tab`, `Escape`, `ArrowDown`, `Control+A`, `Shift+Tab`; undefined for an unknown name. */
export function parseKey(spec: string): ParsedKey | undefined {
  const parts = spec.trim().split("+");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.splice(parts.length - 2, 2, "+");
  const name = parts.pop() ?? "";
  if (!name) return undefined;
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODS[m.trim().toLowerCase()];
    if (!bit) return undefined;
    modifiers |= bit;
  }
  const named = NAMED[name.toLowerCase()];
  const plain = !(modifiers & 7);
  if (named) {
    const p: ParsedKey = { key: named.key, code: named.code, vk: named.vk, modifiers };
    if (named.text && plain) p.text = named.text;
    return p;
  }
  if (/^[a-z]$/i.test(name)) {
    const upper = name.toUpperCase();
    const shifted = (modifiers & 8) !== 0;
    const p: ParsedKey = { key: shifted ? upper : name.toLowerCase(), code: `Key${upper}`, vk: upper.charCodeAt(0), modifiers };
    if (plain) p.text = p.key;
    else if (modifiers & 2 || modifiers & 4) {
      const c = COMMANDS[name.toLowerCase()];
      if (c) p.commands = [c];
    }
    return p;
  }
  if (/^[0-9]$/.test(name)) {
    const p: ParsedKey = { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), modifiers };
    if (plain) p.text = name;
    return p;
  }
  return undefined;
}

export async function mouseClick(session: CdpSession, p: { x: number; y: number }): Promise<void> {
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
}

export async function pressKey(session: CdpSession, k: ParsedKey): Promise<void> {
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: k.modifiers };
  await session.send("Input.dispatchKeyEvent", {
    type: k.text ? "keyDown" : "rawKeyDown",
    ...base,
    ...(k.text ? { text: k.text } : {}),
    ...(k.commands ? { commands: k.commands } : {}),
  });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** Empty text deletes the selection, else the text replaces it. */
export async function insertText(session: CdpSession, text: string): Promise<void> {
  if (text === "") await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
  else await session.send("Input.insertText", { text });
}

/** Keys after which the clipboard may have changed. */
export const touchesClipboard = (k: ParsedKey): boolean => k.key === "Enter" || (!!k.commands && (k.commands.includes("copy") || k.commands.includes("cut")));
