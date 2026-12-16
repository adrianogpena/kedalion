import { config } from "../core/config";
import { commands, declaredCommands, type CommandDef } from "../core/registry";
import { computed, type Signal } from "../core/signal";
import { normalizeBinding } from "./chords";

/** Optional key behaviour a command may carry besides the registry fields. */
export type KeyOptions = {
  /** Fires while typing in a field. Default: true when the first chord has Ctrl, Alt or Meta. */
  inInput?: boolean;
  /** Fires while a modal is open. Default false. */
  inModal?: boolean;
  /** Fires only when the event target sits inside `[data-focus-scope="<focus>"]`. */
  focus?: string;
};
export type KeyCommand = CommandDef & KeyOptions;

export type EffectiveBinding = {
  id: string;
  title: string;
  scope: string;
  focus?: string;
  /** Bindings in canonical form; each is 1-3 chords. */
  bindings: string[][];
  overridden: boolean;
  cmd: KeyCommand;
};

export const MAX_BINDINGS = 4;

function parseList(list: unknown): string[][] {
  if (!Array.isArray(list)) return [];
  const out: string[][] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const b = normalizeBinding(item);
    if (b) out.push(b.split(" "));
    if (out.length >= MAX_BINDINGS) break;
  }
  return out;
}

function userMap(): Record<string, unknown> {
  const k = config.get()?.keybindings;
  return typeof k === "object" && k !== null && !Array.isArray(k) ? (k as Record<string, unknown>) : {};
}

function bindingOf(c: CommandDef, user: Record<string, unknown>): EffectiveBinding {
  const cmd = c as KeyCommand;
  const overridden = Object.prototype.hasOwnProperty.call(user, c.id) && Array.isArray(user[c.id]);
  return {
    id: c.id,
    title: c.title,
    scope: c.scope,
    focus: cmd.focus,
    bindings: parseList(overridden ? user[c.id] : c.keys ?? []),
    overridden,
    cmd,
  };
}

let derived: Signal<EffectiveBinding[]> | undefined;
let catalog: Signal<EffectiveBinding[]> | undefined;

/** Registered commands plus those declared by views that are not mounted yet (for the Keybindings page and conflict checks). */
export function catalogBindings(): Signal<EffectiveBinding[]> {
  catalog ??= computed(() => {
    const user = userMap();
    const live = commands.get();
    const ids = new Set(live.map((c) => c.id));
    return [...live, ...declaredCommands.get().filter((c) => !ids.has(c.id))].map((c) => bindingOf(c, user));
  });
  return catalog;
}

/** Every registered command with its bindings: a `keybindings` entry replaces the defaults, `[]` unbinds, a missing id keeps them. */
export function effectiveBindings(): Signal<EffectiveBinding[]> {
  derived ??= computed(() => {
    const user = userMap();
    return commands.get().map((c) => bindingOf(c, user));
  });
  return derived;
}

function overlaps(a: string, b: string): boolean {
  return a === b || a === "global" || b === "global";
}

function startsWith(long: string[], short: string[]): boolean {
  return long.length > short.length && short.every((c, i) => long[i] === c);
}

/**
 * Commands whose bindings clash with `binding` (text, 1-3 chords) in `scope`: the same binding in the same
 * scope or in global against a view, or one binding being the start of a longer one. Commands with a
 * different focus scope never conflict. `selfId` is left out.
 */
export function conflictsOf(
  binding: string,
  scope: string,
  opts: { selfId?: string; focus?: string } = {},
): EffectiveBinding[] {
  const norm = normalizeBinding(binding);
  if (!norm) return [];
  const mine = norm.split(" ");
  const out: EffectiveBinding[] = [];
  for (const o of catalogBindings().get()) {
    if (o.id === opts.selfId) continue;
    if (!overlaps(o.scope, scope)) continue;
    if ((o.focus ?? "") !== (opts.focus ?? "")) continue;
    const clash = o.bindings.some(
      (ob) =>
        (ob.length === mine.length && ob.every((c, i) => c === mine[i])) ||
        startsWith(ob, mine) ||
        startsWith(mine, ob),
    );
    if (clash) out.push(o);
  }
  return out;
}
