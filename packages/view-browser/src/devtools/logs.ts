import type { BrowserConsoleEntry, BrowserNetworkEntry } from "@kedalion/contract/browser";
import { RpcError } from "../../../ui/src/core/rpc";
import { computed, signal, type Signal } from "../../../ui/src/core/signal";
import type { BrowserCtx } from "../ctx";
import { devtoolsStateStrings as S } from "../strings/devtools-state";
import type { LogBook } from "./types";

// The server rings (packages/cdp/src/logs.ts), which web code cannot import.
const CONSOLE_CAP = 2000;
const NETWORK_CAP = 1000;

/** One log: entries by id in arrival order, published to `list` by `flush`. */
function createList<E extends { id: number }>(cap: number) {
  const byId = new Map<number, E>();
  const list: Signal<E[]> = signal<E[]>([]);
  let dirty = false;
  return {
    list,
    upsert(e: E): void {
      byId.set(e.id, e);
      if (byId.size > cap) byId.delete(byId.keys().next().value!);
      dirty = true;
    },
    empty(): void {
      byId.clear();
      dirty = true;
    },
    flush(): void {
      if (!dirty) return;
      dirty = false;
      if (byId.size || list.get().length) list.set([...byId.values()]);
    },
  };
}

/** Spec: browser.md L321, L401. Conventions: "Log messages". */
export function createLogBook(ctx: BrowserCtx): LogBook {
  const { store, stream, call } = ctx;
  const consoleLog = createList<BrowserConsoleEntry>(CONSOLE_CAP);
  const network = createList<BrowserNetworkEntry>(NETWORK_CAP);
  const preserve = signal(false);
  // The server can send a tab's flag while the dock is closed, so every tab's last value is kept.
  const preserved = new Map<string, boolean>();
  const errorCount = computed(() => consoleLog.list.get().filter((e) => e.level === "error").length);
  let active = false;
  let scheduled = false;
  let disposed = false;

  const flush = (): void => {
    scheduled = false;
    consoleLog.flush();
    network.flush();
  };

  // A frame, not a microtask: each socket message is its own task.
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
    else setTimeout(flush, 0);
  };

  const emptyNow = (): void => {
    consoleLog.empty();
    network.empty();
    flush();
  };

  const shown = (tab: string): boolean => active && tab === store.activeId.get();

  const offs = [
    store.on("console", (m) => {
      if (!shown(m.tab)) return;
      consoleLog.upsert(m.entry as BrowserConsoleEntry);
      schedule();
    }),
    store.on("network", (m) => {
      if (!shown(m.tab)) return;
      network.upsert(m.entry as BrowserNetworkEntry);
      schedule();
    }),
    // Batched with the backlog that follows, so a re-sent log does not flash empty.
    store.on("logsCleared", (m) => {
      if (!shown(m.tab)) return;
      (m.kind === "console" ? consoleLog : network).empty();
      schedule();
    }),
    store.on("preserve", (m) => {
      preserved.set(m.tab, m.on);
      if (m.tab === store.activeId.get()) preserve.set(m.on);
    }),
    store.activeId.subscribe((tab) => {
      preserve.set(tab !== undefined && preserved.get(tab) === true);
      emptyNow();
    }),
  ];

  const report = async (run: () => Promise<unknown>, fallback: string): Promise<void> => {
    try {
      await run();
      ctx.error(undefined);
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : fallback;
      if (e instanceof RpcError && (e.kind === "invalid" || e.kind === "forbidden" || e.kind === "notfound")) ctx.notice(message);
      else ctx.error(message);
    }
  };

  const setActive = (on: boolean): void => {
    if (disposed) return;
    active = on;
    stream.send({ type: "panes", console: on, network: on });
    if (!on) emptyNow();
  };

  return {
    console: consoleLog.list,
    network: network.list,
    preserve,
    errorCount,
    setActive,
    async clear(kind) {
      const tab = store.activeId.get();
      if (tab !== undefined) await report(() => call("logs.clear", { tab, kind }), S.clearFailed);
    },
    async setPreserve(on) {
      const tab = store.activeId.get();
      // One flag per tab: the route sets both logs whatever `kind` says.
      if (tab !== undefined) await report(() => call("logs.preserve", { tab, kind: "console", on }), S.preserveFailed);
    },
    dispose() {
      if (disposed) return;
      if (active) setActive(false);
      disposed = true;
      for (const off of offs) off();
    },
  };
}
