import { chordFromEvent, hasCommandModifier, type KeyEventLike } from "./chords";
import type { EffectiveBinding } from "./bindings";

export type KeyEventData = KeyEventLike & {
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: unknown;
  preventDefault(): void;
};

export type EngineDeps = {
  bindings(): EffectiveBinding[];
  view(): string;
  timeout(): number;
  modalOpen(): boolean;
};

const ZOOM_KEYS = new Set(["=", "+", "-", "0"]);
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "radio", "range", "color", "file", "image", "submit", "reset"]);
const OWN_SELECTOR = "[data-keys-own], .cm-editor, .xterm";

function el(target: unknown): Element | undefined {
  const t = target as { closest?: unknown } | null | undefined;
  return t && typeof t.closest === "function" ? (t as Element) : undefined;
}

/** True when the target is a text field (input, textarea, select or editable content). */
export function inField(target: unknown): boolean {
  const e = el(target);
  if (!e) return false;
  const tag = e.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has(((e as HTMLInputElement).type ?? "text").toLowerCase());
  return (e as HTMLElement).isContentEditable === true || e.closest('[contenteditable="true"],[contenteditable=""]') !== null;
}

function allowedInOwn(target: unknown, id: string): boolean {
  const e = el(target);
  const own = e?.closest(OWN_SELECTOR);
  if (!own) return true;
  const allow = (own.getAttribute("data-keys-allow") ?? "").split(/\s+/);
  return allow.includes(id) || allow.includes("*");
}

function inFocusScope(target: unknown, focus: string | undefined): boolean {
  if (!focus) return true;
  const e = el(target);
  return !!e?.closest(`[data-focus-scope="${focus}"]`);
}

type Cand = { b: EffectiveBinding; chords: string[] };

export function createKeyEngine(deps: EngineDeps): { handle(e: KeyEventData): void; reset(): void } {
  let pending: string[] | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset(): void {
    pending = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function candidates(): Cand[] {
    const view = deps.view();
    const all = deps.bindings().filter((b) => (b.scope === view || b.scope === "global") && b.cmd.when?.() !== false);
    const ordered = [...all.filter((b) => b.scope === view), ...all.filter((b) => b.scope !== view)];
    return ordered.flatMap((b) => b.bindings.map((chords) => ({ b, chords })));
  }

  function allowed(c: Cand, target: unknown, continuing: boolean): boolean {
    const cmd = c.b.cmd;
    if (!allowedInOwn(target, c.b.id)) return false;
    if (!inFocusScope(target, cmd.focus)) return false;
    if (!continuing && inField(target) && !(cmd.inInput ?? hasCommandModifier(c.chords[0]!))) return false;
    if (deps.modalOpen() && !cmd.inModal) return false;
    return true;
  }

  function handle(e: KeyEventData): void {
    if (e.isComposing || e.keyCode === 229) return;
    const chord = chordFromEvent(e);
    if (!chord) return;
    if (e.defaultPrevented && !(e.ctrlKey && ZOOM_KEYS.has(e.key))) return;

    const continuing = pending !== undefined;
    const seq = [...(pending ?? []), chord];
    reset();

    const matching = candidates().filter((c) => seq.every((s, i) => c.chords[i] === s) && c.chords.length >= seq.length);
    const usable = matching.filter((c) => allowed(c, e.target, continuing));

    const exact = usable.find((c) => c.chords.length === seq.length);
    if (exact) {
      e.preventDefault();
      try {
        const r = exact.b.cmd.run();
        if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch((err) => console.error(err));
      } catch (err) {
        console.error(err);
      }
      return;
    }
    if (usable.length > 0) {
      e.preventDefault();
      pending = seq;
      timer = setTimeout(reset, deps.timeout());
      return;
    }
    if (continuing) e.preventDefault();
  }

  return { handle, reset };
}
