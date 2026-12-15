/** Open tabs (explorer.md L165-195). */
import { signal } from "../../../ui/src/core/signal";
import {
  activate,
  activeTab,
  addTab,
  closeTabs,
  findTab,
  focusedPane,
  navigate,
  newTab,
  openBeside,
  pinTab,
  rewriteRoutes,
  setDirty,
  setPreview,
  singlePane,
  tabsToClose,
} from "../model/layout";
import { explorerWorkspaceStrings as S } from "@kedalion/strings";
import type { Buffers, FileRef, Layout, OpenOptions, Projects, Route, StateDeps, Tab, TextBuffer, Workspace } from "../types";

const blankTab = (): Tab<Route> => newTab<Route>({ kind: "untitled", lang: "text" });
const tabsOf = (l: Layout<Route>): Tab<Route>[] => l.panes.flatMap((p) => p.tabs);
const under = (ref: FileRef, from: FileRef): boolean =>
  ref.project === from.project && (from.path === "" || ref.path === from.path || ref.path.startsWith(`${from.path}/`));
const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
const isDiff = (r: Route): boolean => r.kind === "diff" || r.kind === "changes";
const sameFile = (r: Route, ref: FileRef): boolean => r.kind === "file" && r.project === ref.project && r.path === ref.path;
/** Routes with the same identity keep the tab's buffer. */
const identity = (r: Route): string => (r.kind === "file" ? `file:${r.project}:${r.path}` : r.kind);

export function createWorkspace(deps: StateDeps, parts: { buffers: Buffers; projects: Pick<Projects, "list"> }, initial?: Layout<Route>): Workspace {
  const { buffers } = parts;
  const layout = signal<Layout<Route>>(initial ?? singlePane(blankTab()));
  const maximized = signal<string | undefined>(undefined);
  const compareWith = signal<FileRef | undefined>(undefined);
  const lines = new Map<string, number>();
  const watched = new Map<TextBuffer, () => void>();
  const guards = new Set<(routes: Route[]) => Promise<boolean>>();
  let disposed = false;
  let queued = false;

  /** Each tab follows its buffer: the dirty flag, and a file that turned into an untitled draft (vanished before its recovery). */
  function flags(): void {
    let next = layout.get();
    for (const tab of tabsOf(next)) {
      const b = buffers.of(tab.id);
      const draft = tab.route.kind === "file" && !b?.ref.get() ? b?.untitled.get() : undefined;
      if (draft) next = navigate(next, tab.id, { kind: "untitled", lang: draft.lang, target: draft.target }, { replace: true });
      next = setDirty(next, tab.id, b?.dirty.get() === true);
    }
    layout.set(next);
  }

  function sync(): void {
    if (disposed) return;
    const found = new Set<TextBuffer>();
    for (const tab of tabsOf(layout.get())) {
      const b = buffers.of(tab.id);
      if (b) found.add(b);
    }
    for (const [b, off] of watched) {
      if (found.has(b)) continue;
      off();
      watched.delete(b);
    }
    for (const b of found) {
      if (watched.has(b)) continue;
      // `key` changes last when a buffer changes what it is.
      const offs = [b.dirty.subscribe(flags), b.key.subscribe(flags)];
      watched.set(b, () => offs.forEach((off) => off()));
    }
    flags();
  }

  /** The view opens a tab's buffer in reaction to the layout, after this store saw it. */
  function later(): void {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  }

  /** `keep`: the routes were rewritten and the buffers follow them. */
  function apply(next: Layout<Route>, keep = false): void {
    const old = layout.get();
    if (next !== old) {
      const routes = new Map(tabsOf(next).map((t) => [t.id, t.route]));
      // Before the layout is set: the view opens the next buffer of a tab as soon as it is.
      for (const tab of tabsOf(old)) {
        const route = routes.get(tab.id);
        if (!route) lines.delete(tab.id);
        if (!route || (!keep && identity(route) !== identity(tab.route))) buffers.release(tab.id);
      }
      const max = maximized.get();
      if (max && (next.focused !== max || !next.panes.some((p) => p.id === max))) maximized.set(undefined);
      layout.set(next);
    }
    sync();
    later();
  }

  function isBlank(tab: Tab<Route>): boolean {
    const r = tab.route;
    if (r.kind === "welcome") return true;
    if (r.kind !== "untitled" || r.target !== undefined) return false;
    const b = buffers.of(tab.id);
    return b ? !b.dirty.get() && b.text.get() === "" && b.untitled.get()?.target === undefined : !r.text;
  }

  /** Puts `route` into an existing tab and shows it. */
  function reuse(l: Layout<Route>, tab: Tab<Route>, route: Route): Layout<Route> {
    const pane = l.panes.find((p) => p.tabs.some((t) => t.id === tab.id))!;
    return activate(navigate(l, tab.id, route, { replace: true }), pane.id, tab.id);
  }

  function place(route: Route, opts: OpenOptions): { layout: Layout<Route>; id: string } {
    const l = layout.get();
    const preview = opts.preview === true;
    const tab: Tab<Route> = preview ? { ...newTab(route), preview: true } : newTab(route);
    if (opts.side) return { layout: openBeside(l, tab), id: tab.id };
    if (route.kind === "file") {
      const same = tabsOf(l).find((t) => sameFile(t.route, route));
      if (same) {
        const shown = reuse(l, same, same.route);
        return { layout: preview ? shown : pinTab(shown, same.id), id: same.id };
      }
    }
    const current = activeTab(l);
    if (isDiff(route)) {
      const slot = isDiff(current.route) ? current : [focusedPane(l), ...l.panes].flatMap((p) => p.tabs).find((t) => isDiff(t.route));
      if (slot) return { layout: reuse(l, slot, route), id: slot.id };
    } else if (preview) {
      const slot = focusedPane(l).tabs.find((t) => t.preview);
      if (slot) return { layout: reuse(l, slot, route), id: slot.id };
    }
    if (isBlank(current)) return { layout: setPreview(reuse(l, current, route), current.id, preview), id: current.id };
    return { layout: addTab(l, tab), id: tab.id };
  }

  function open(route: Route, opts: OpenOptions = {}): string {
    sync();
    const placed = place(route, opts);
    if (opts.line !== undefined) lines.set(placed.id, opts.line);
    apply(placed.layout);
    return placed.id;
  }

  /** A tab of the same file that has not opened the buffer yet takes hold of it, so no closing tab is the last one. */
  function handOver(closing: Set<string>): void {
    for (const id of closing) {
      const b = buffers.of(id);
      const ref = b?.ref.get();
      if (!b || !ref || !buffers.holders(b).every((h) => closing.has(h))) continue;
      const other = tabsOf(layout.get()).find((t) => !closing.has(t.id) && sameFile(t.route, ref));
      if (other) buffers.open(ref, other.id);
    }
  }

  function nameOf(b: TextBuffer): string {
    const path = b.ref.get()?.path ?? b.untitled.get()?.target;
    return path ? baseName(path) : S.untitled;
  }

  /** Saves the dirty buffers that lose their last holder, unless the answer is "Don't Save". */
  async function settle(closing: Set<string>): Promise<boolean> {
    const dirty = new Set<TextBuffer>();
    for (const id of closing) {
      const b = buffers.of(id);
      if (b?.dirty.get() && buffers.holders(b).every((h) => closing.has(h))) dirty.add(b);
    }
    const quiet = deps.setting<boolean>("explorer.confirmCloseDirty") === false;
    const asked = [...dirty].filter((b) => !quiet || (!b.ref.get() && b.untitled.get()?.target === undefined));
    if (asked.length) {
      const names = asked.map(nameOf);
      const answer = await deps.ask.confirm({
        title: S.unsavedTitle,
        message: names.length === 1 ? S.unsavedOne(names[0]!) : S.unsavedMany(names),
        ok: S.save,
        alt: S.dontSave,
      });
      if (answer.choice === "alt") for (const b of asked) dirty.delete(b);
      else if (!answer.ok) return false;
    }
    for (const b of dirty) {
      const result = await b.save();
      // Text typed during the save is still unsaved.
      if (!result.ok || b.dirty.get()) return false;
    }
    return true;
  }

  async function closeIds(ids: string[], ask: boolean): Promise<boolean> {
    const closing = new Set(ids);
    if (!closing.size) return true;
    if (ask) {
      const routes = tabsOf(layout.get()).flatMap((t) => (closing.has(t.id) ? [t.route] : []));
      for (const guard of [...guards]) if (!(await guard(routes))) return false;
    }
    handOver(closing);
    if (ask && !(await settle(closing))) return false;
    apply(closeTabs(layout.get(), [...closing], blankTab));
    return true;
  }

  const offSavedAs = buffers.onSavedAs((tabId, target, ref) => {
    const l = layout.get();
    const old = findTab(l, tabId)?.route;
    if (!old) return;
    const lang = buffers.of(tabId)?.untitled.get()?.lang ?? (old.kind === "untitled" ? old.lang : "text");
    const route: Route = ref ? { kind: "file", ...ref } : { kind: "untitled", lang, target, saved: true };
    apply(navigate(l, tabId, route, { replace: true }), true);
  });
  const offRecovered = buffers.recovered.subscribe(later);
  sync();

  return {
    layout,
    maximized,
    compareWith,
    activeRoute: () => activeTab(layout.get()).route,
    openFile: (ref, opts) => open({ kind: "file", project: ref.project, path: ref.path }, opts),
    open,
    takeLine(tabId) {
      const line = lines.get(tabId);
      lines.delete(tabId);
      return line;
    },
    update: (fn) => apply(fn(layout.get())),
    close(tabId, mode = "one") {
      sync();
      return closeIds(
        tabsToClose(layout.get(), tabId, mode).map((t) => t.id),
        true,
      );
    },
    closeWhere(test, opts) {
      sync();
      return closeIds(
        tabsOf(layout.get()).flatMap((t) => (test(t.route) ? [t.id] : [])),
        opts?.ask !== false,
      );
    },
    moved(from, to) {
      const ref = (r: FileRef): FileRef => {
        if (!under(r, from)) return r;
        const rest = r.path.slice(from.path.length).replace(/^\//, "");
        return { project: to.project, path: [to.path, rest].filter(Boolean).join("/") };
      };
      const route = (r: Route): Route => {
        if (r.kind === "diff") return { ...r, left: ref(r.left), right: ref(r.right) };
        if (r.kind !== "file" && r.kind !== "changes" && r.kind !== "terminal") return r;
        return under(r, from) ? { ...r, ...ref({ project: r.project, path: r.path }) } : r;
      };
      buffers.moved(from, to);
      const compared = compareWith.get();
      if (compared) compareWith.set(ref(compared));
      apply(rewriteRoutes(layout.get(), route, blankTab), true);
    },
    deleted(gone) {
      const compared = compareWith.get();
      if (compared && under(compared, gone)) compareWith.set(undefined);
      const hit = (r: Route): boolean =>
        r.kind === "diff" ? under(r.left, gone) || under(r.right, gone) : (r.kind === "file" || r.kind === "changes") && under(r, gone);
      apply(rewriteRoutes(layout.get(), (r) => (hit(r) ? null : r), blankTab));
    },
    dirtyUnder(ref) {
      sync();
      return tabsOf(layout.get()).filter((t) => t.dirty && t.route.kind === "file" && under(t.route, ref)).length;
    },
    async saveAll() {
      sync();
      const dirty = new Set<TextBuffer>();
      for (const tab of tabsOf(layout.get())) {
        const b = buffers.of(tab.id);
        if (b?.dirty.get()) dirty.add(b);
      }
      for (const b of dirty) if (!(await b.save()).ok) return false;
      return true;
    },
    addCloseGuard(fn) {
      guards.add(fn);
      return () => void guards.delete(fn);
    },
    dispose() {
      disposed = true;
      offSavedAs();
      offRecovered();
      for (const off of watched.values()) off();
      watched.clear();
      guards.clear();
      lines.clear();
    },
  };
}
