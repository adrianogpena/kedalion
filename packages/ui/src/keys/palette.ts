import { openFolder } from "../settings-pages/info";
import { saveSetting, setting } from "../core/config";
import { commands, views } from "../core/registry";
import { rpc, type RouteShape } from "../core/rpc";
import { go, route } from "../core/router";
import { ask, notify } from "../core/services";
import { connection, popout } from "../core/socket";
import { uiKeysStrings as S } from "@kedalion/strings";
import { effectiveBindings } from "./bindings";
import { filterItems, type PaletteItem } from "./score";

type Def<Id extends string, I, O> = RouteShape & {
  id: Id;
  input: { _zod: { input: I } };
  output: { _zod: { output: O } };
};
type WindowList = Def<"window.list", Record<string, never>, { supported: boolean; windows: { id: string; view: string }[] }>;
type WindowPopOut = Def<"window.popOut", { view: string; title?: string }, { supported: boolean; id?: string }>;
type ConfigOpenFile = Def<"config.openFile", Record<string, never>, { ok: true }>;
type AppQuit = Def<"app.quit", Record<string, never>, { quitting: boolean }>;

const DEPTHS = ["ink", "dusk", "slate", "paper", "auto"] as const;

export type PaletteState = { native: boolean; popped: Set<string> };

function chordHint(id: string): string | undefined {
  const b = effectiveBindings().get().find((x) => x.id === id);
  return b?.bindings[0]?.join(" ");
}

function blocked(reason: string): () => void {
  return () => notify.notice(reason);
}

/** The items for the current view, in the spec's order. */
export function buildItems(state: PaletteState): PaletteItem[] {
  const inPopout = popout !== undefined;
  const view = route.get().view;
  const viewList = views.get();
  const viewTitle = viewList.find((v) => v.id === view)?.title ?? view;
  const items: PaletteItem[] = [];

  if (!inPopout) {
    for (const v of viewList) {
      items.push({
        id: `go:${v.id}`,
        group: S.groupGo,
        label: S.goTo(v.title),
        keywords: ["go", v.id, v.title],
        hint: chordHint(`nav.${v.id}`),
        run: () =>
          state.popped.has(v.id) ? rpc<WindowPopOut>("window.popOut", { view: v.id, title: v.title }) : go(v.id),
      });
    }
  }
  items.push({
    id: "app:settings",
    group: S.groupGo,
    label: S.openSettings,
    keywords: ["settings", "preferences"],
    hint: chordHint("app.settings"),
    run: () => commandRun("app.settings"),
  });
  if (!inPopout) {
    items.push({
      id: "app:notifications",
      group: S.groupGo,
      label: S.toggleNotifications,
      keywords: ["notifications", "log", "toasts"],
      hint: chordHint("app.notifications"),
      run: () => commandRun("app.notifications"),
    });
    items.push({
      id: "app:keys",
      group: S.groupGo,
      label: S.openKeybindings,
      keywords: ["keybindings", "shortcuts", "keys"],
      hint: chordHint("app.keybindings"),
      run: () => commandRun("app.keybindings"),
    });
  }

  const depth = setting<string>("appearance.depth");
  const night = setting<boolean>("appearance.nightShift") === true;
  for (const d of DEPTHS) {
    const stop = d === "paper" && night;
    items.push({
      id: `theme:${d}`,
      group: S.groupTheme,
      label: S.themeLabel(S.themeNames[d]!),
      keywords: ["theme", d],
      run: stop ? blocked(S.paperBlocked) : () => saveSetting({ appearance: { depth: d } }),
    });
  }
  const turnOn = !night;
  items.push({
    id: "theme:nightShift",
    group: S.groupTheme,
    label: S.nightShiftLabel(turnOn ? "on" : "off"),
    keywords: ["theme", "night", "nightshift"],
    run: turnOn && depth === "paper" ? blocked(S.nightShiftBlocked) : () => saveSetting({ appearance: { nightShift: turnOn } }),
  });

  items.push({
    id: "app:settingsFile",
    group: S.groupApp,
    label: S.openConfigFile,
    keywords: ["config", "settings", "file"],
    run: () => rpc<ConfigOpenFile>("config.openFile", {}),
  });
  items.push({
    id: "app:logs",
    group: S.groupApp,
    label: S.openLogs,
    keywords: ["log", "logs", "folder"],
    run: () => openFolder("logs").catch((e) => notify.errorBar("palette.logs", e instanceof Error ? e.message : String(e))),
  });
  if (!inPopout && state.native) {
    items.push({
      id: "window.popOut",
      group: S.groupApp,
      label: S.popOut(viewTitle),
      keywords: ["popout", "window"],
      hint: chordHint("window.popOut"),
      run: () => rpc<WindowPopOut>("window.popOut", { view, title: viewTitle }),
    });
  }
  if (!state.native) {
    items.push({
      id: "app:quit",
      group: S.groupApp,
      label: S.quit,
      keywords: ["quit", "exit", "stop"],
      run: async () => {
        const r = await ask.confirm({ title: S.quitTitle, message: S.quitMessage, ok: S.quitOk, danger: true });
        if (!r.ok) return;
        await rpc<AppQuit>("app.quit", {});
        connection.set("stopped");
      },
    });
  }

  for (const c of commands.get()) {
    if (c.scope !== view || c.when?.() === false) continue;
    items.push({
      id: c.id,
      group: viewTitle,
      label: c.title,
      keywords: [c.id],
      hint: chordHint(c.id),
      run: () => c.run(),
    });
  }
  return items;
}

function commandRun(id: string): unknown {
  const c = commands.get().find((x) => x.id === id);
  return c && c.when?.() !== false ? c.run() : undefined;
}

export async function loadPaletteState(state: PaletteState): Promise<void> {
  try {
    const r = await rpc<WindowList>("window.list", {});
    state.native = r.supported;
    state.popped = new Set(r.windows.map((w) => w.view));
  } catch {
    // keep the last known state
  }
}

export type Palette = { toggle(): void; isOpen(): boolean; destroy(): void };

export function createPalette(root: HTMLElement, state: PaletteState): Palette {
  const dialog = document.createElement("dialog");
  dialog.className = "nc-palette";
  dialog.setAttribute("aria-label", S.paletteLabel);
  const find = document.createElement("div");
  find.className = "nc-palette-find";
  const prompt = document.createElement("span");
  prompt.textContent = ":";
  prompt.setAttribute("aria-hidden", "true");
  const input = document.createElement("input");
  input.type = "text";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "kd-palette-list");
  input.setAttribute("aria-autocomplete", "list");
  input.placeholder = S.palettePlaceholder;
  input.autocomplete = "off";
  input.spellcheck = false;
  find.append(prompt, input);
  const list = document.createElement("ul");
  list.className = "nc-palette-list";
  list.id = "kd-palette-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", S.paletteList);
  const note = document.createElement("p");
  note.className = "nc-palette-note";
  dialog.append(find, list, note);
  root.append(dialog);

  let all: PaletteItem[] = [];
  let rows: PaletteItem[] = [];
  let sel = 0;

  function draw(): void {
    rows = filterItems(all, input.value);
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    list.replaceChildren(
      ...rows.map((item, i) => {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.id = `kd-pal-${i}`;
        li.dataset.i = String(i);
        li.setAttribute("aria-selected", String(i === sel));
        const title = document.createElement("span");
        title.textContent = item.label;
        const kbd = document.createElement("kbd");
        kbd.textContent = item.hint ? `${item.group} · ${item.hint}` : item.group;
        li.append(title, kbd);
        return li;
      }),
    );
    input.setAttribute("aria-activedescendant", rows.length ? `kd-pal-${sel}` : "");
    note.textContent = rows.length ? "" : S.noMatch;
    list.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }

  function move(to: number): void {
    if (!rows.length) return;
    sel = Math.max(0, Math.min(rows.length - 1, to));
    draw();
  }

  function pick(i: number): void {
    const item = rows[i];
    if (!item) return;
    dialog.close();
    try {
      const r = item.run();
      if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch((e) => console.error(e));
    } catch (e) {
      console.error(e);
    }
  }

  input.addEventListener("input", () => {
    sel = 0;
    draw();
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(sel + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(sel - 1);
        break;
      case "PageDown":
        e.preventDefault();
        move(sel + 8);
        break;
      case "PageUp":
        e.preventDefault();
        move(sel - 8);
        break;
      case "Home":
        e.preventDefault();
        move(0);
        break;
      case "End":
        e.preventDefault();
        move(rows.length - 1);
        break;
      case "Enter":
        e.preventDefault();
        pick(sel);
        break;
    }
  });
  dialog.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    dialog.close();
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    dialog.close();
  });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
    const li = (e.target as Element | null)?.closest?.('[role="option"]') as HTMLElement | null;
    if (li?.dataset.i !== undefined) pick(Number(li.dataset.i));
  });

  function open(): void {
    all = buildItems(state);
    input.value = "";
    sel = 0;
    draw();
    dialog.showModal();
    input.focus();
    void loadPaletteState(state);
  }

  return {
    toggle() {
      if (dialog.open) dialog.close();
      else open();
    },
    isOpen: () => dialog.open,
    destroy() {
      if (dialog.open) dialog.close();
      dialog.remove();
    },
  };
}
