import { ask as realAsk, type Ask } from "../../../ui/src/core/services";
import type { BrowserCtx, ViewportHandle } from "../ctx";
import { browserOverlaysStrings as S } from "@kedalion/strings";

/** File chooser: the app file picker (one file); the path goes back, an empty list on cancel. */
export function mountChooser(vp: ViewportHandle, ctx: BrowserCtx, ask: Pick<Ask, "file"> = realAsk): () => void {
  return ctx.store.on("fileChooser", (msg) => {
    void (async () => {
      let path: string | undefined;
      try {
        path = await ask.file({ mode: "open" });
      } catch {
        path = undefined;
      }
      try {
        await ctx.call("fileChooser.answer", { tab: msg.tab, id: msg.id, paths: path ? [path] : [] });
      } catch (e) {
        ctx.error(e instanceof Error && e.message ? e.message : S.chooserFailed);
      }
      vp.focus();
    })();
  });
}
