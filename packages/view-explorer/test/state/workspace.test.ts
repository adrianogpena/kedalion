import { describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { activeTab, splitPane } from "../../src/model/layout";
import { createWorkspace } from "../../src/state/workspace";
import type { ConfirmResult } from "../../../ui/src/core/services";
import type { Buffers, FileRef, StateDeps, TextBuffer } from "../../src/types";

function setup(settings: Record<string, unknown> = {}) {
  const held = new Map<string, TextBuffer>();
  const saved: string[] = [];
  const failing = new Set<string>();
  const released: string[] = [];
  const moves: [FileRef, FileRef][] = [];
  const asked: { message: string; alt?: unknown }[] = [];
  let answer: ConfirmResult = { ok: true };
  let savedAs: (tabId: string, target: string, ref: FileRef | undefined) => void = () => {};
  const byKey = new Map<string, TextBuffer>();

  const make = (key: string, ref: FileRef | undefined, text = ""): TextBuffer => {
    const dirty = signal(false);
    return {
      key: signal(key),
      ref: signal(ref),
      untitled: signal(ref ? undefined : { lang: "text", saved: false }),
      text: signal(text),
      dirty,
      save: async () => {
        saved.push(key);
        if (failing.has(key)) return { ok: false, reason: "error" };
        dirty.set(false);
        return { ok: true };
      },
    } as unknown as TextBuffer;
  };
  const hold = (key: string, tabId: string, ref: FileRef | undefined) => {
    const b = byKey.get(key) ?? make(key, ref);
    byKey.set(key, b);
    held.set(tabId, b);
    return b;
  };
  const buffers = {
    of: (tabId: string) => held.get(tabId),
    holders: (b: TextBuffer) => [...held].filter(([, x]) => x === b).map(([id]) => id),
    open: (ref: FileRef, tabId: string) => hold(`${ref.project}:${ref.path}`, tabId, ref),
    release: (tabId: string) => {
      released.push(tabId);
      held.delete(tabId);
    },
    moved: (from: FileRef, to: FileRef) => void moves.push([from, to]),
    recovered: signal([]),
    onSavedAs: (fn: typeof savedAs) => ((savedAs = fn), () => {}),
  } as unknown as Buffers;
  const deps = {
    setting: (key: string) => settings[key],
    ask: {
      confirm: async (o: { message: string }) => {
        asked.push(o);
        return answer;
      },
    },
  } as unknown as StateDeps;

  const ws = createWorkspace(deps, { buffers, projects: { list: signal([]) } });
  const file = (path: string): FileRef => ({ project: "p", path });
  const openHeld = (path: string) => {
    const id = ws.openFile(file(path));
    const b = buffers.open(file(path), id);
    ws.update((l) => l);
    return { id, b };
  };
  const tabs = () => ws.layout.get().panes.flatMap((p) => p.tabs);
  const paths = () => tabs().map((t) => (t.route.kind === "file" ? t.route.path : t.route.kind));
  return {
    ws,
    buffers,
    file,
    openHeld,
    tabs,
    paths,
    saved,
    failing,
    released,
    moves,
    asked,
    untitled: (tabId: string) => hold(`untitled:${tabId}`, tabId, undefined),
    answer: (a: ConfirmResult) => (answer = a),
    savedAs: (tabId: string, target: string, ref?: FileRef) => savedAs(tabId, target, ref),
  };
}

describe("open", () => {
  test("starts with one untitled tab, which a file takes over", () => {
    const t = setup();
    expect(t.paths()).toEqual(["untitled"]);
    t.ws.openFile(t.file("a"));
    expect(t.paths()).toEqual(["a"]);
  });

  test("an untitled tab with text is not blank", () => {
    const t = setup();
    t.untitled(t.tabs()[0]!.id).text.set("x");
    t.ws.openFile(t.file("a"));
    expect(t.paths()).toEqual(["untitled", "a"]);
  });

  test("an open file is activated and pinned unless previewed", () => {
    const t = setup();
    const a = t.ws.openFile(t.file("a"), { preview: true });
    t.ws.openFile(t.file("b"));
    expect(t.ws.openFile(t.file("a"), { preview: true })).toBe(a);
    expect(t.tabs()[0]!.preview).toBe(true);
    t.ws.openFile(t.file("a"));
    expect(t.tabs()[0]!.preview).toBeUndefined();
  });

  test("a preview replaces the preview tab and releases its buffer", () => {
    const t = setup();
    t.ws.openFile(t.file("a"));
    const b = t.ws.openFile(t.file("b"), { preview: true });
    expect(t.ws.openFile(t.file("c"), { preview: true })).toBe(b);
    expect(t.paths()).toEqual(["a", "c"]);
    expect(t.released).toContain(b);
  });

  test("there is one diff or changes tab", () => {
    const t = setup();
    t.ws.openFile(t.file("a"));
    const d = t.ws.open({ kind: "changes", project: "p", path: "a" });
    t.ws.openFile(t.file("a"));
    expect(t.ws.open({ kind: "diff", left: t.file("a"), right: t.file("b") })).toBe(d);
    expect(t.paths()).toEqual(["a", "diff"]);
  });

  test("side opens a new tab in the pane to the right", () => {
    const t = setup();
    t.ws.openFile(t.file("a"));
    t.ws.openFile(t.file("a"), { side: true });
    expect(t.ws.layout.get().panes.length).toBe(2);
  });

  test("a line waits until it is taken", () => {
    const t = setup();
    const id = t.ws.openFile(t.file("a"), { line: 7 });
    expect(t.ws.takeLine(id)).toBe(7);
    expect(t.ws.takeLine(id)).toBeUndefined();
  });
});

describe("dirty and close", () => {
  test("the tab flag follows the buffer and pins a preview", () => {
    const t = setup();
    const id = t.ws.openFile(t.file("a"), { preview: true });
    const b = t.buffers.open(t.file("a"), id);
    t.ws.update((l) => l);
    b.dirty.set(true);
    expect(activeTab(t.ws.layout.get())).toMatchObject({ dirty: true });
    expect(activeTab(t.ws.layout.get()).preview).toBeUndefined();
    b.dirty.set(false);
    expect(activeTab(t.ws.layout.get()).dirty).toBe(false);
  });

  test("asks once, saves in turn and stops at the first failure", async () => {
    const t = setup();
    const a = t.openHeld("a");
    const b = t.openHeld("b");
    a.b.dirty.set(true);
    b.b.dirty.set(true);
    t.failing.add("p:a");
    expect(await t.ws.close(a.id, "all")).toBe(false);
    expect(t.asked.length).toBe(1);
    expect(t.saved).toEqual(["p:a"]);
    expect(t.paths()).toEqual(["a", "b"]);
  });

  test("Don't Save closes, dismiss keeps everything", async () => {
    const t = setup();
    const a = t.openHeld("a");
    a.b.dirty.set(true);
    t.answer({ ok: false });
    expect(await t.ws.close(a.id)).toBe(false);
    expect(t.paths()).toEqual(["a"]);
    t.answer({ ok: false, choice: "alt" });
    expect(await t.ws.close(a.id)).toBe(true);
    expect(t.saved).toEqual([]);
    expect(t.released).toContain(a.id);
    expect(t.paths()).toEqual(["untitled"]);
  });

  test("asks only when the last tab of the file closes", async () => {
    const t = setup();
    const a = t.openHeld("a");
    a.b.dirty.set(true);
    t.ws.update((l) => splitPane(l, a.id, "right"));
    expect(await t.ws.close(a.id)).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.buffers.holders(a.b).length).toBe(1);
  });

  test("without confirmation it saves, but an untitled without target still asks", async () => {
    const t = setup({ "explorer.confirmCloseDirty": false });
    const a = t.openHeld("a");
    a.b.dirty.set(true);
    expect(await t.ws.close(a.id)).toBe(true);
    expect(t.asked).toEqual([]);
    expect(t.saved).toEqual(["p:a"]);
    const id = t.tabs()[0]!.id;
    t.untitled(id).dirty.set(true);
    expect(await t.ws.close(id)).toBe(true);
    expect(t.asked.length).toBe(1);
  });

  test("a guard cancels before the question", async () => {
    const t = setup();
    const a = t.openHeld("a");
    a.b.dirty.set(true);
    t.ws.addCloseGuard(async () => false);
    expect(await t.ws.close(a.id)).toBe(false);
    expect(t.asked).toEqual([]);
  });
});

describe("rename, delete and save as", () => {
  test("a move rewrites routes, diff sides and compareWith", () => {
    const t = setup();
    t.ws.openFile(t.file("d/a"));
    t.ws.open({ kind: "diff", left: t.file("d/a"), right: t.file("x") });
    t.ws.compareWith.set(t.file("d/a"));
    t.ws.moved(t.file("d"), t.file("e"));
    expect(t.tabs()[0]!.route).toEqual({ kind: "file", project: "p", path: "e/a" });
    expect(t.tabs()[1]!.route).toEqual({ kind: "diff", left: t.file("e/a"), right: t.file("x") });
    expect(t.ws.compareWith.get()).toEqual(t.file("e/a"));
    expect(t.moves.length).toBe(1);
    expect(t.released.length).toBe(1);
  });

  test("a delete closes the tabs under the path", () => {
    const t = setup();
    const a = t.openHeld("d/a");
    a.b.dirty.set(true);
    expect(t.ws.dirtyUnder(t.file("d"))).toBe(1);
    t.ws.open({ kind: "diff", left: t.file("x"), right: t.file("d/a") });
    t.ws.compareWith.set(t.file("d/a"));
    t.ws.deleted(t.file("d"));
    expect(t.paths()).toEqual(["untitled"]);
    expect(t.ws.compareWith.get()).toBeUndefined();
    expect(t.asked).toEqual([]);
  });

  test("a file that turned into an untitled draft takes the untitled route", () => {
    const t = setup();
    const a = t.openHeld("a");
    const released = t.released.length;
    a.b.ref.set(undefined);
    a.b.untitled.set({ lang: "text", target: "C:/p/a", saved: false });
    a.b.key.set(`untitled:${a.id}`);
    expect(t.tabs()[0]!.route).toEqual({ kind: "untitled", lang: "text", target: "C:/p/a" });
    expect(t.released.length).toBe(released);
  });

  test("a saved untitled becomes the file's tab, or keeps its target outside", () => {
    const t = setup();
    const id = t.tabs()[0]!.id;
    t.savedAs(id, "C:/out/n.txt");
    expect(t.tabs()[0]!.route).toEqual({ kind: "untitled", lang: "text", target: "C:/out/n.txt", saved: true });
    t.savedAs(id, "C:/p/n.txt", t.file("n.txt"));
    expect(t.tabs()[0]!.route).toEqual({ kind: "file", project: "p", path: "n.txt" });
    expect(t.released).not.toContain(id);
  });
});
