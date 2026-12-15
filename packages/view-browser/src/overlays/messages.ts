import type { BrowserCtx } from "../ctx";
import { browserOverlaysStrings as S } from "@kedalion/strings";

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Download lines and the server's notice and error messages. */
export function mountMessages(ctx: BrowserCtx): () => void {
  const offs = [
    ctx.store.on("download", (msg) => {
      const name = baseName(msg.path);
      if (msg.state === "done") ctx.notice(S.downloaded(name));
      else ctx.error(S.downloadFailed(name));
    }),
    ctx.store.on("notice", (msg) => ctx.notice(msg.text)),
    ctx.store.on("error", (msg) => ctx.error(msg.message)),
  ];
  return () => offs.forEach((off) => off());
}
