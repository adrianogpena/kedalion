/**
 * What no part of the view does by itself: `explorer.autoReveal`, and the Git colours of the tabs
 * (`explorer.gitDecorations`). The other settings are read where they are used.
 */
import { effect, signal } from "../../../ui/src/core/signal";
import { activeTab } from "../model/layout";
import { type GitMarks, type GitTone, marksOf } from "../model/git-marks";
import type { ExplorerState, FileRef } from "../types";

const GIT_DEBOUNCE_MS = 300;
const SKIPPED = new Set(["node_modules", ".git"]);

/** Runs `reveal` when another file becomes the active one and the setting is on. Returns the cleanup. */
export function autoReveal(state: Pick<ExplorerState, "deps" | "workspace">, reveal: (ref: FileRef) => void): () => void {
  let last = "";
  return effect(() => {
    const on = state.deps.setting<boolean | undefined>("explorer.autoReveal") === true;
    const tab = activeTab(state.workspace.layout.get());
    const route = tab.route;
    if (!on || route.kind !== "file") return void (last = "");
    const key = `${tab.id}:${route.project}:${route.path}`;
    if (key === last) return;
    last = key;
    if (route.path.split("/").some((part) => SKIPPED.has(part))) return;
    const ref = { project: route.project, path: route.path };
    // Outside the effect: what `reveal` reads must not run it again.
    queueMicrotask(() => reveal(ref));
  });
}

/**
 * Sets `data-syntax` on the document from `editor.syntaxTheme`; the colours are CSS variables, so open editors follow at once.
 * The Nocturne family sets none: its tokens apply, and the shell picks the palette (`mountAppearance`). Returns the cleanup.
 */
export function syntaxTheme(state: Pick<ExplorerState, "deps">, root: HTMLElement): () => void {
  const off = effect(() => {
    const id = state.deps.setting<string | undefined>("editor.syntaxTheme") ?? "nocturne";
    if (id === "nocturne" || id === "nocturne-tinted") root.removeAttribute("data-syntax");
    else root.setAttribute("data-syntax", id);
  });
  return () => {
    off();
    root.removeAttribute("data-syntax");
  };
}

export interface TabMarks {
  /** May be read in an effect: it runs again when the marks arrive. */
  tone(ref: FileRef): GitTone | undefined;
  destroy(): void;
}

/** The marks of the projects that have a file tab open. */
export function createTabMarks(state: Pick<ExplorerState, "deps" | "workspace" | "changes">): TabMarks {
  const { deps, workspace, changes } = state;
  const marks = signal<ReadonlyMap<string, GitMarks>>(new Map());
  const asked = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let dead = false;

  function open(): Set<string> {
    const tabs = workspace.layout.get().panes.flatMap((p) => p.tabs);
    return new Set(tabs.flatMap((t) => (t.route.kind === "file" ? [t.route.project] : [])));
  }

  async function load(project: string): Promise<void> {
    let next: GitMarks;
    try {
      next = marksOf(await deps.call("git.status", { root: project }));
    } catch {
      // No git or no repository: no marks and no error.
      next = marksOf({ files: [] });
    }
    if (dead || marks.get().get(project)?.key === next.key) return;
    marks.set(new Map(marks.get()).set(project, next));
  }

  const stop = effect(() => {
    if (deps.setting<boolean | undefined>("explorer.gitDecorations") === false) return void asked.clear();
    for (const project of open()) {
      if (asked.has(project)) continue;
      asked.add(project);
      queueMicrotask(() => void load(project));
    }
  });
  const off = changes.on(({ project }) => {
    if (!asked.has(project)) return;
    clearTimeout(timers.get(project));
    timers.set(
      project,
      setTimeout(() => void load(project), GIT_DEBOUNCE_MS),
    );
  });

  return {
    tone: (ref) => marks.get().get(ref.project)?.files.get(ref.path)?.tone,
    destroy() {
      dead = true;
      stop();
      off();
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}
