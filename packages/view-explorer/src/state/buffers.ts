/** Text buffers and their journal rows (explorer.md L141, L197-212, L343-351). */
import type { Buffers, Changes, Projects, StateDeps } from "../types";
import { notImplemented } from "../skeleton";

export function createBuffers(_deps: StateDeps, _parts: { changes: Pick<Changes, "on" | "own">; projects: Pick<Projects, "locate" | "list"> }): Buffers {
  return notImplemented("g13");
}
