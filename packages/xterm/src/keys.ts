export const PANE_COMMANDS = {
  "terminal.zoomIn": ["Ctrl+=", "Ctrl++", "Ctrl+Shift++"],
  "terminal.zoomOut": ["Ctrl+-"],
  "terminal.zoomReset": ["Ctrl+0"],
  "terminal.scrollLineUp": ["Ctrl+Shift+ArrowUp"],
  "terminal.scrollLineDown": ["Ctrl+Shift+ArrowDown"],
  "terminal.scrollPageUp": ["Ctrl+Shift+PageUp"],
  "terminal.scrollPageDown": ["Ctrl+Shift+PageDown"],
  "terminal.scrollTop": ["Ctrl+Shift+Home"],
  "terminal.scrollBottom": ["Ctrl+Shift+End"],
  "terminal.clear": ["Ctrl+Shift+K"],
  "terminal.pasteEdit": ["Ctrl+Alt+V"],
} as const satisfies Record<string, readonly string[]>;
export type PaneCommand = keyof typeof PANE_COMMANDS;

export const FIND_CHORDS: readonly string[] = ["Ctrl+Shift+F"];
export const PREV_CHORDS: readonly string[] = ["Ctrl+Alt+ArrowUp"];
export const NEXT_CHORDS: readonly string[] = ["Ctrl+Alt+ArrowDown"];
export const APP_CHORDS_DEFAULT: readonly string[] = [];

export type KeyLike = { key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean };

export type TerminalKeyAction = "app" | "find" | "prevCommand" | "nextCommand" | "copy" | "paste" | "shiftEnter" | "terminal" | PaneCommand;

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"]);

/** `Ctrl+Alt+Shift+Meta+<Key>`; empty for a modifier-only press. */
export function chordOf(e: KeyLike): string {
  if (MODIFIER_KEYS.has(e.key) || !e.key) return "";
  const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

export type KeyTable = {
  find: ReadonlySet<string>;
  prev: ReadonlySet<string>;
  next: ReadonlySet<string>;
  app: ReadonlySet<string>;
  pane: ReadonlyMap<string, PaneCommand>;
};

/** `Ctrl+Shift+Alt` order differs between the spec text and `chordOf`; table chords are normalised to chordOf's order. */
export function normalizeChord(chord: string): string {
  const parts = chord.split("+");
  let key = parts.pop() ?? "";
  if (key === "" && parts.length) {
    key = "+";
    parts.pop();
  }
  const mods = new Set(parts);
  const out: string[] = [];
  for (const m of ["Ctrl", "Alt", "Shift", "Meta"]) if (mods.has(m)) out.push(m);
  out.push(key.length === 1 ? key.toUpperCase() : key);
  return out.join("+");
}

export function buildKeyTable(overrides: Partial<Record<PaneCommand | "terminal.find" | "terminal.prevCommand" | "terminal.nextCommand", readonly string[]>> = {}, appChords: readonly string[] = APP_CHORDS_DEFAULT): KeyTable {
  const norm = (list: readonly string[]) => new Set(list.map(normalizeChord));
  const pane = new Map<string, PaneCommand>();
  for (const id of Object.keys(PANE_COMMANDS) as PaneCommand[]) {
    for (const c of overrides[id] ?? PANE_COMMANDS[id]) pane.set(normalizeChord(c), id);
  }
  return {
    find: norm(overrides["terminal.find"] ?? FIND_CHORDS),
    prev: norm(overrides["terminal.prevCommand"] ?? PREV_CHORDS),
    next: norm(overrides["terminal.nextCommand"] ?? NEXT_CHORDS),
    app: norm(appChords),
    pane,
  };
}

/**
 * Priority per keydown: find, prev/next command, pane command, allowed app chords, copy (only with a
 * selection), paste, Shift+Enter (ESC CR), else the program.
 */
export function terminalKeyAction(e: KeyLike, hasSelection: boolean, table: KeyTable): TerminalKeyAction {
  const chord = chordOf(e);
  if (!chord) return "terminal";
  if (table.find.has(chord)) return "find";
  if (table.prev.has(chord)) return "prevCommand";
  if (table.next.has(chord)) return "nextCommand";
  const own = table.pane.get(chord);
  if (own) return own;
  if (table.app.has(chord)) return "app";
  if ((chord === "Ctrl+C" || chord === "Ctrl+Shift+C") && hasSelection) return "copy";
  if (chord === "Ctrl+V" || chord === "Ctrl+Shift+V") return "paste";
  if (chord === "Shift+Enter") return "shiftEnter";
  return "terminal";
}

export const SHIFT_ENTER_SEQUENCE = "\x1b\r";
