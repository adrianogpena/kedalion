import type { BrowserEmulation, BrowserStatus } from "@kedalion/contract/browser";
import type { BrowserTabInfo, ServerMsg } from "@kedalion/contract/browser-protocol";
import { computed, signal, type Signal } from "../../../ui/src/core/signal";
import { RpcError } from "../../../ui/src/core/rpc";
import type { BrowserCall } from "../api";
import { browserStateStrings as stateStrings } from "@kedalion/strings";
import type { BrowserStream } from "./stream";

export type DialogMsg = Extract<ServerMsg, { type: "dialog" }>;
export type TransientType = "select" | "fileChooser" | "contextmenu" | "clipboard" | "download" | "notice" | "error" | "console" | "network" | "logsCleared" | "preserve";
export type TransientMsg<T extends TransientType> = Extract<ServerMsg, { type: T }>;

export interface BrowserStore {
  tabs: Signal<BrowserTabInfo[]>;
  activeId: Signal<string | undefined>;
  activeTab: Signal<BrowserTabInfo | undefined>;
  status: Signal<BrowserStatus | undefined>;
  favorites: Signal<string[]>;
  dialogs: Signal<Map<string, DialogMsg>>;
  paused: Signal<Map<string, string | undefined>>;
  emulation: Signal<Map<string, BrowserEmulation>>;
  refreshStatus(): Promise<void>;
  /** Optimistic; resolves false (after reverting) when the server refuses. */
  setFavorites(list: string[]): Promise<boolean>;
  answerDialog(tab: string, accept: boolean, text?: string): void;
  on<T extends TransientType>(type: T, fn: (msg: TransientMsg<T>) => void): () => void;
  dispose(): void;
}

const TRANSIENT = new Set<string>(["select", "fileChooser", "contextmenu", "clipboard", "download", "notice", "error", "console", "network", "logsCleared", "preserve"]);

function without<V>(map: Map<string, V>, keep: (tab: string) => boolean): Map<string, V> {
  const next = new Map<string, V>();
  for (const [k, v] of map) if (keep(k)) next.set(k, v);
  return next.size === map.size ? map : next;
}

export function createBrowserStore(stream: BrowserStream, call: BrowserCall): BrowserStore {
  const tabs = signal<BrowserTabInfo[]>([]);
  const activeId = signal<string | undefined>(undefined);
  const activeTab = computed(() => {
    const id = activeId.get();
    return id === undefined ? undefined : tabs.get().find((t) => t.id === id);
  });
  const status = signal<BrowserStatus | undefined>(undefined);
  const favorites = signal<string[]>([]);
  const dialogs = signal<Map<string, DialogMsg>>(new Map());
  const paused = signal<Map<string, string | undefined>>(new Map());
  const emulation = signal<Map<string, BrowserEmulation>>(new Map());
  const listeners = new Map<string, Set<(msg: never) => void>>();
  let disposed = false;

  const refreshStatus = async (): Promise<void> => {
    try {
      const s = await call("status", {});
      if (!disposed) status.set(s);
    } catch (e) {
      if (!disposed) status.set({ state: "failed", error: e instanceof Error ? e.message : stateStrings.unavailable });
    }
  };

  const loadFavorites = async (): Promise<void> => {
    try {
      const r = await call("favorites.get", {});
      if (!disposed) favorites.set(r.favorites);
    } catch {
      // keep the empty list
    }
  };

  function onTabs(msg: Extract<ServerMsg, { type: "tabs" }>): void {
    tabs.set(msg.tabs);
    activeId.set(msg.active);
    const byId = new Map(msg.tabs.map((t) => [t.id, t]));
    dialogs.set(without(dialogs.get(), (id) => byId.get(id)?.dialog === true));
    paused.set(without(paused.get(), (id) => byId.has(id)));
    emulation.set(without(emulation.get(), (id) => byId.has(id)));
  }

  const offMessage = stream.onMessage((msg) => {
    if (disposed) return;
    switch (msg.type) {
      case "tabs":
        onTabs(msg);
        return;
      case "dialog":
        dialogs.set(new Map(dialogs.get()).set(msg.tab, msg));
        return;
      case "paused": {
        const next = new Map(paused.get());
        if (msg.paused) next.set(msg.tab, msg.reason);
        else next.delete(msg.tab);
        paused.set(next);
        return;
      }
      case "emulation": {
        const next = new Map(emulation.get());
        if (msg.emulation) next.set(msg.tab, msg.emulation as unknown as BrowserEmulation);
        else next.delete(msg.tab);
        emulation.set(next);
        return;
      }
    }
    if (TRANSIENT.has(msg.type)) for (const fn of [...(listeners.get(msg.type) ?? [])]) fn(msg as never);
  });

  const offTicket = stream.onTicketError((e) => {
    if (disposed) return;
    if (e instanceof RpcError && e.code === "browserUnavailable") status.set({ state: "failed", error: e.message || stateStrings.unavailable });
  });

  let wasOpen = false;
  const offState = stream.state.subscribe((s) => {
    if (s === "open" && !wasOpen) void refreshStatus();
    wasOpen = s === "open";
  });

  void refreshStatus();
  void loadFavorites();

  return {
    tabs,
    activeId,
    activeTab,
    status,
    favorites,
    dialogs,
    paused,
    emulation,
    refreshStatus,
    async setFavorites(list) {
      const prev = favorites.get();
      favorites.set(list);
      try {
        await call("favorites.set", { favorites: list });
        return true;
      } catch {
        if (favorites.get() === list) favorites.set(prev);
        return false;
      }
    },
    answerDialog(tab, accept, text) {
      dialogs.set(without(dialogs.get(), (id) => id !== tab));
      stream.send({ type: "dialogAnswer", tab, accept, ...(text === undefined ? {} : { text }) });
    },
    on(type, fn) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn as (msg: never) => void);
      return () => void set.delete(fn as (msg: never) => void);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offMessage();
      offTicket();
      offState();
      listeners.clear();
    },
  };
}
