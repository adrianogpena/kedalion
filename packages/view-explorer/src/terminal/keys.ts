/** The `terminal.*` commands of a terminal tab (terminal.md "Keys") and what the app keeps while one has focus. */
import { FIND_CHORDS, NEXT_CHORDS, PREV_CHORDS } from "../../../xterm/src/keys";
import { type CreateTerminalOptions, PANE_COMMANDS } from "../../../xterm/src";
import { effectiveBindings } from "../../../ui/src/keys/bindings";
import { chordFromEvent } from "../../../ui/src/keys/chords";
import { explorerTerminalTabStrings as S } from "@kedalion/strings";

const DEFAULTS: Record<string, readonly string[]> = {
  ...PANE_COMMANDS,
  "terminal.find": FIND_CHORDS,
  "terminal.prevCommand": PREV_CHORDS,
  "terminal.nextCommand": NEXT_CHORDS,
};

export const TERMINAL_COMMANDS: Record<string, { title: string; keys: readonly string[] }> = Object.fromEntries(
  Object.entries(DEFAULTS).map(([id, keys]) => [id, { title: S.commands[id.slice("terminal.".length) as keyof typeof S.commands], keys }]),
);

/** The rebound terminal commands, as `createTerminal` takes them. */
export function keyOverrides(): CreateTerminalOptions["keys"] {
  const out: Record<string, string[]> = {};
  for (const b of effectiveBindings().get()) {
    if (b.overridden && b.id in DEFAULTS) out[b.id] = b.bindings.map((chords) => chords.join(" "));
  }
  return out;
}

export const APP_COMMANDS = ["palette.toggle", "app.keybindings", "explorer.tab.saveAll", "explorer.pane.maximize"];

/** True for a key of one of `APP_COMMANDS`, both chords of a two-chord binding included. */
export function createAppKeys(): (e: KeyboardEvent) => boolean {
  let pending: string[] = [];
  return (e) => {
    const chord = chordFromEvent(e);
    if (!chord) return false;
    const seq = [...pending, chord];
    const hits = effectiveBindings()
      .get()
      .filter((b) => APP_COMMANDS.includes(b.id))
      .flatMap((b) => b.bindings)
      .filter((chords) => seq.every((s, i) => chords[i] === s));
    pending = hits.length && !hits.some((c) => c.length === seq.length) ? seq : [];
    return hits.length > 0;
  };
}
