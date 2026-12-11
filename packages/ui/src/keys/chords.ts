const MOD_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;

const MOD_ALIAS: Record<string, string> = {
  ctrl: "Ctrl",
  ctl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
};

const NAMED = [
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
];
const NAMED_LOWER = new Map(NAMED.map((n) => [n.toLowerCase(), n]));

const KEY_ALIAS: Record<string, string> = {
  esc: "Escape",
  del: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  minus: "-",
  hyphen: "-",
  plus: "+",
};

const IGNORED_KEYS = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "AltGraph",
  "OS",
  "Dead",
  "Unidentified",
  "Process",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "FnLock",
  "Hyper",
  "Super",
  "Symbol",
  "SymbolLock",
]);

export const MAX_CHORD_LENGTH = 100;
export const MAX_BINDING_CHORDS = 3;

function normalizeKey(key: string): string | undefined {
  if (key === " ") return "Space";
  if ([...key].length === 1) return /^[a-z0-9]$/i.test(key) ? key.toUpperCase() : key;
  const lower = key.toLowerCase();
  const alias = KEY_ALIAS[lower];
  if (alias) return alias;
  const named = NAMED_LOWER.get(lower);
  if (named) return named;
  const f = /^f(\d{1,2})$/.exec(lower);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return `F${Number(f[1])}`;
  return undefined;
}

function build(mods: Iterable<string>, key: string): string {
  const set = new Set(mods);
  return [...MOD_ORDER.filter((m) => set.has(m)), key].join("+");
}

/** Canonical chord text (`Ctrl+Alt+Shift+Meta+Key`), or undefined when it cannot be read. */
export function normalizeChord(text: string): string | undefined {
  const t = text.trim();
  if (!t || t.length > MAX_CHORD_LENGTH) return undefined;
  let keyText: string;
  let modTexts: string[];
  if (t === "+") {
    keyText = "+";
    modTexts = [];
  } else if (t.endsWith("++")) {
    keyText = "+";
    const rest = t.slice(0, -2);
    modTexts = rest === "" ? [] : rest.split("+");
  } else {
    const parts = t.split("+");
    keyText = parts.pop() ?? "";
    modTexts = parts;
  }
  const mods: string[] = [];
  for (const m of modTexts) {
    const canon = MOD_ALIAS[m.trim().toLowerCase()];
    if (!canon) return undefined;
    mods.push(canon);
  }
  const key = normalizeKey(keyText);
  if (!key) return undefined;
  return build(mods, key);
}

/** Canonical binding text: 1-3 chords separated by single spaces, or undefined. */
export function normalizeBinding(text: string): string | undefined {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 1 || parts.length > MAX_BINDING_CHORDS) return undefined;
  const out: string[] = [];
  for (const p of parts) {
    const c = normalizeChord(p);
    if (!c) return undefined;
    out.push(c);
  }
  return out.join(" ");
}

export type KeyEventLike = {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
};

/** Canonical chord of a key event: letters and digits from `code` (layout independent), else `key`. Modifier-only and unknown keys give undefined. */
export function chordFromEvent(e: KeyEventLike): string | undefined {
  if (IGNORED_KEYS.has(e.key)) return undefined;
  const code = e.code ?? "";
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(code)) key = code[3];
  else if (/^Digit[0-9]$/.test(code)) key = code[5];
  else key = normalizeKey(e.key);
  if (!key) return undefined;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Meta");
  return build(mods, key);
}

/** True when the chord has Ctrl, Alt or Meta (default for firing while typing). */
export function hasCommandModifier(chord: string): boolean {
  const parts = chord.split("+");
  parts.pop();
  return parts.some((m) => m === "Ctrl" || m === "Alt" || m === "Meta");
}
