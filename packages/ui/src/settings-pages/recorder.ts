import { MAX_BINDING_CHORDS, normalizeBinding } from "../keys/chords";

export type Recorder = {
  /** Adds a chord; a chord later than the timeout (or a fourth step) starts a new sequence. */
  feed(chord: string, now?: number): void;
  /** Removes the last step; with none left on an existing binding, marks it removed. */
  backspace(): void;
  /** Replaces the recording by typed text (empty text clears the typed override). */
  type(text: string): void;
  /** The binding in canonical form, "" when none/removed/invalid. */
  value(): string;
  removed(): boolean;
  typed(): string;
  typedInvalid(): boolean;
  steps(): string[];
};

export function createRecorder(opts: { timeout: () => number; existing: boolean }): Recorder {
  let steps: string[] = [];
  let last = 0;
  let removed = false;
  let typed = "";
  return {
    feed(chord, now = performance.now()) {
      removed = false;
      typed = "";
      if (steps.length > 0 && now - last > opts.timeout()) steps = [];
      if (steps.length >= MAX_BINDING_CHORDS) steps = [];
      steps.push(chord);
      last = now;
    },
    backspace() {
      typed = "";
      if (steps.length > 0) steps.pop();
      else if (opts.existing) removed = true;
    },
    type(text) {
      typed = text;
      removed = false;
    },
    value() {
      if (removed) return "";
      if (typed) return normalizeBinding(typed) ?? "";
      return steps.join(" ");
    },
    removed: () => removed,
    typed: () => typed,
    typedInvalid: () => typed !== "" && normalizeBinding(typed) === undefined,
    steps: () => [...steps],
  };
}
