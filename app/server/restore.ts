// g8: crash-loop dialog, crash restore, the 60 s tick.
// Spec: lifecycle.md L30-32 (steps 12-14), L62-102 (crash decision, state per scenario), L128-138 (maintenance, worker failure, sleep and resume).
import { notImplemented, type App, type RestoreParts, type Ticks } from "./types";

export function createRestore(_app: App): RestoreParts {
  return notImplemented("g8");
}

export function createTicks(_app: App, _clock?: { now(): number; setInterval(fn: () => void, ms: number): () => void }): Ticks {
  return notImplemented("g8");
}
