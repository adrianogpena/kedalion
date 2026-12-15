import type { BrowserTabInfo } from "@kedalion/contract/browser-protocol";
import { setting } from "../../../ui/src/core/config";
import type { BrowserCtx } from "../ctx";
import { browserTabsStrings as S } from "@kedalion/strings";

export interface TabActions {
  newTab(): Promise<void>;
  close(id?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  closeOthers(id: string): Promise<void>;
  closeRight(id: string): Promise<void>;
  closeEnded(): Promise<void>;
  togglePin(id: string): Promise<void>;
  reload(id?: string): Promise<void>;
}

const CHUNK = 100;

function message(e: unknown): string {
  return e instanceof Error && e.message ? e.message : S.actionFailed;
}

export function tabActions(ctx: BrowserCtx): TabActions {
  const { store, call } = ctx;

  async function guard(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      ctx.error(message(e));
    }
  }

  async function activate(id: string): Promise<void> {
    if (id === store.activeId.get()) return;
    await call("tabs.activate", { id });
  }

  async function cycle(step: 1 | -1): Promise<void> {
    const tabs = store.tabs.get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === store.activeId.get());
    const to = tabs[((i < 0 ? 0 : i) + step + tabs.length) % tabs.length];
    if (to) await activate(to.id);
  }

  async function closeMany(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const r = await call("tabs.closeMany", { ids: ids.slice(i, i + CHUNK) });
      for (const err of r.errors ?? []) if (err.code !== "pinned") ctx.notice(err.message || S.actionFailed);
    }
  }

  const unpinned = (list: BrowserTabInfo[]): string[] => list.filter((t) => t.pinned === null).map((t) => t.id);

  return {
    newTab: () => guard(() => ctx.openText(setting<string | undefined>("browser.home") ?? "", { newTab: true })),
    close: (id) =>
      guard(async () => {
        const target = id ?? store.activeId.get();
        if (target === undefined) return;
        const tabs = store.tabs.get();
        const i = tabs.findIndex((t) => t.id === target);
        const shown = target === store.activeId.get();
        const neighbour = shown && i >= 0 ? (tabs[i + 1] ?? tabs[i - 1]) : undefined;
        await call("tabs.close", { id: target });
        if (neighbour) await call("tabs.activate", { id: neighbour.id });
      }),
    next: () => guard(() => cycle(1)),
    prev: () => guard(() => cycle(-1)),
    closeOthers: (id) =>
      guard(async () => {
        const ids = unpinned(store.tabs.get().filter((t) => t.id !== id));
        if (ids.length) await closeMany(ids);
      }),
    closeRight: (id) =>
      guard(async () => {
        const tabs = store.tabs.get();
        const i = tabs.findIndex((t) => t.id === id);
        const ids = i < 0 ? [] : unpinned(tabs.slice(i + 1));
        if (ids.length) await closeMany(ids);
      }),
    closeEnded: () => guard(async () => void (await call("tabs.closeStale", { only: "ended" }))),
    togglePin: (id) =>
      guard(async () => {
        const tab = store.tabs.get().find((t) => t.id === id);
        if (!tab) return;
        await call("tabs.pin", { id, on: tab.pinned === null });
      }),
    reload: (id) =>
      guard(async () => {
        const target = id ?? store.activeId.get();
        if (target !== undefined) await call("tabs.navigate", { id: target, action: "reload" });
      }),
  };
}
