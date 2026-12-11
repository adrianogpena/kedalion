import { createTicketStore } from "../ext/g10";
import type { DashboardRuntime } from "../types";

/** Keeps one `tickets:<config>` subscription while a Tickets item exists or the board has tickets. */
export function createTicketsSubscriber(rt: DashboardRuntime): { sync(): void; stop(): void } {
  let topic = "";
  let off: (() => void) | undefined;
  let stopped = false;

  const release = () => {
    off?.();
    off = undefined;
    topic = "";
  };

  const sync = () => {
    if (stopped) return;
    const item = rt.layouts.firstItemOfKind("tickets");
    let wanted = item !== undefined;
    if (!wanted) {
      try {
        wanted = createTicketStore(rt.mctx.db).read().tickets.length > 0;
      } catch {
        wanted = false;
      }
    }
    if (!wanted) {
      release();
      return;
    }
    const next = `tickets:${JSON.stringify(item?.config ?? {})}`;
    if (off && next === topic) return;
    release();
    try {
      off = rt.mctx.ctx.subscribe(next, () => {});
      topic = next;
    } catch (err) {
      rt.mctx.log.warn(`tickets subscriber: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const offLayouts = rt.layouts.onChange(sync);
  sync();
  return {
    sync,
    stop() {
      stopped = true;
      offLayouts();
      release();
    },
  };
}
