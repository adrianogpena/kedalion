import { effectiveBindings } from "../../../ui/src/keys/bindings";
import { chordFromEvent } from "../../../ui/src/keys/chords";

/** The commands whose keys the app keeps while a session terminal has focus; every other key goes to Claude. */
export const APP_COMMANDS = ["agents.focusList", "agents.nextWaiting", "palette.toggle", "app.keybindings"];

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
