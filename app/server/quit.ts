// g7: quit guard, shutdown sequence, OS logoff.
// Spec: lifecycle.md L38-56 (shutdown, OS logoff), L104-117 (writers), process.md (shutdown order); app.md L165, L210-212 (app.quit, confirm).
import { notImplemented, type Quit, type QuitDeps } from "./types";

export function createQuit(_deps: QuitDeps): Quit {
  return notImplemented("g7");
}
