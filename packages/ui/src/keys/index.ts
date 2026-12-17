import { setting } from "../core/config";
import { registerCommand, views } from "../core/registry";
import { go, route } from "../core/router";
import { rpc } from "../core/rpc";
import { onTopic, popout } from "../core/socket";
import { uiKeysStrings as S } from "@kedalion/strings";
import { createKeyEngine, type KeyEventData } from "./engine";
import { effectiveBindings, type KeyCommand } from "./bindings";
import { createPalette, loadPaletteState, type PaletteState } from "./palette";

export { chordFromEvent, normalizeBinding, normalizeChord } from "./chords";
export { conflictsOf, effectiveBindings } from "./bindings";
export type { EffectiveBinding, KeyCommand, KeyOptions } from "./bindings";
export { filterItems, scoreItem } from "./score";

const NAV_KEYS: Record<string, string> = {
  dashboard: "Ctrl+1",
  agents: "Ctrl+2",
  explorer: "Ctrl+3",
  browser: "Ctrl+4",
};

function modalOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

/** Mounts the chord engine, the shell commands and the palette. Returns the cleanup. */
export function mountKeys(root: HTMLElement): () => void {
  const state: PaletteState = { native: false, popped: new Set() };
  const palette = createPalette(root, state);
  const engine = createKeyEngine({
    bindings: () => effectiveBindings().get(),
    view: () => route.get().view,
    timeout: () => {
      const t = setting<number>("keyboard.chordTimeout");
      return typeof t === "number" && t > 0 ? t : 1500;
    },
    modalOpen,
  });

  const unregister: Array<() => void> = [];
  const add = (def: KeyCommand): void => {
    unregister.push(registerCommand(def));
  };
  const inPopout = (): boolean => popout !== undefined;

  add({
    id: "palette.toggle",
    title: S.cmdPaletteToggle,
    scope: "global",
    keys: ["Ctrl+Shift+P", "F1"],
    inInput: true,
    inModal: true,
    run: () => palette.toggle(),
  });
  add({
    id: "app.settings",
    title: S.cmdSettings,
    scope: "global",
    keys: ["Ctrl+,"],
    run: () => go("settings", inPopout() ? { page: route.get().view } : undefined),
  });
  add({
    id: "app.keybindings",
    title: S.cmdKeybindings,
    scope: "global",
    keys: ["Ctrl+K Ctrl+S"],
    when: () => !inPopout(),
    run: () => go("settings", { page: "general" }),
  });

  let navUnregister: Array<() => void> = [];
  const syncNav = (): void => {
    for (const u of navUnregister) u();
    navUnregister = views.get().map((v) =>
      registerCommand({
        id: `nav.${v.id}`,
        title: S.cmdNav(v.title),
        scope: "global",
        keys: NAV_KEYS[v.id] ? [NAV_KEYS[v.id]!] : [],
        when: () => !inPopout(),
        run: () => {
          if (state.popped.has(v.id)) void rpc("window.popOut", { view: v.id, title: v.title }).catch(() => {});
          else go(v.id);
        },
      }),
    );
  };
  syncNav();
  const stopViews = views.subscribe(syncNav);

  const onKey = (e: KeyboardEvent): void => engine.handle(e as unknown as KeyEventData);
  globalThis.addEventListener("keydown", onKey);
  void loadPaletteState(state);
  const stopWindows = onTopic("windows", (data) => {
    state.popped = new Set(
      Array.isArray(data) ? data.map((w) => (w as { view?: unknown }).view).filter((x): x is string => typeof x === "string") : [],
    );
  });

  return () => {
    globalThis.removeEventListener("keydown", onKey);
    stopViews();
    stopWindows();
    engine.reset();
    for (const u of navUnregister) u();
    for (const u of unregister) u();
    palette.destroy();
  };
}
