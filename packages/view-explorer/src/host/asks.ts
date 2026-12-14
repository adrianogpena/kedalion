/**
 * The page asks about drafts (`ui.dirty`, `ui.save`, `ui.flush`), registered for the whole page: they
 * also answer while the view is off screen, and say "nothing unsaved" when it was never mounted.
 */
import { onAsk } from "../../../ui/src/core/socket";
import type { ExplorerState } from "../types";

export function registerExplorerAsks(get: () => ExplorerState | undefined, on: typeof onAsk = onAsk): () => void {
  const state = async () => {
    const s = get();
    await s?.ready;
    return s;
  };
  const offs = [
    on("ui.dirty", async () => (await state())?.buffers.counts() ?? { unsaved: 0, untitled: 0 }),
    on("ui.save", async () => ({ ok: (await (await state())?.workspace.saveAll()) ?? true })),
    on("ui.flush", async (body) => {
      await (await state())?.flush({ discard: body.discard === true });
      return { ok: true };
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
