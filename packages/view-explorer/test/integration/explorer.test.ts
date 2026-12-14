import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { createExplorerState } from "../../src/state/persist";
import type { ExplorerState } from "../../src/types";
import { fakeServer, fakeTimers } from "./fake-server";

useDom();

const clock = fakeTimers();
let server: ReturnType<typeof fakeServer>;
const made: ExplorerState[] = [];

beforeEach(() => {
  clock.install();
  server = fakeServer();
});
afterEach(() => {
  for (const s of made.splice(0)) s.dispose();
  clock.restore();
});

async function start(settings: Record<string, unknown> = {}): Promise<ExplorerState> {
  const state = createExplorerState(server.deps(settings), server.io);
  made.push(state);
  await state.ready;
  await clock.settle();
  return state;
}

const tabs = (s: ExplorerState) => s.workspace.layout.get().panes.flatMap((p) => p.tabs);
const kinds = (s: ExplorerState) => tabs(s).map((t) => (t.route.kind === "file" ? t.route.path : t.route.kind));

/** Does what the view does: a tab of a file holds its buffer. */
async function openFile(s: ExplorerState, path: string) {
  const id = s.workspace.openFile({ project: "p1", path });
  const b = s.buffers.open({ project: "p1", path }, id);
  await clock.settle();
  return { id, b };
}

describe("Explorer state", () => {
  test("first use shows Welcome, a later blank start one untitled tab", async () => {
    const first = await start();
    expect(kinds(first)).toEqual(["welcome"]);
    await clock.advance(500);
    expect(server.layout()).not.toBeNull();
    first.workspace.update((l) => ({ ...l, panes: l.panes.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, route: { kind: "untitled", lang: "text" } })) })) }));
    await first.flush();
    expect(kinds(await start())).toEqual(["untitled"]);
  });

  test("open, edit, save and a conflict", async () => {
    const state = await start();
    const { id, b } = await openFile(state, "a.txt");
    expect(b.text.get()).toBe("one\n");
    b.edit("mine\n");
    expect(tabs(state).find((t) => t.id === id)!.dirty).toBe(true);
    expect((await b.save()).ok).toBe(true);
    expect(server.files.get("p1:a.txt")!.text).toBe("mine\n");
    expect(b.dirty.get()).toBe(false);

    b.edit("again\n");
    server.files.set("p1:a.txt", { text: "theirs\n", etag: "other" });
    expect(await b.save()).toEqual({ ok: false, reason: "banner" });
    expect(b.banner.get()).toBe("stale");
    expect(server.files.get("p1:a.txt")!.text).toBe("theirs\n");
    expect((await b.save({ overwrite: true })).ok).toBe(true);
    expect(server.files.get("p1:a.txt")!.text).toBe("again\n");
    expect(server.errors).toEqual([]);
  });

  test("a crash brings the draft back dirty", async () => {
    const before = await start();
    const { id, b } = await openFile(before, "a.txt");
    b.edit("draft\n");
    await clock.advance(3000);
    before.dispose();

    const after = await start();
    const restored = after.buffers.of(id)!;
    expect(restored.text.get()).toBe("draft\n");
    expect(restored.dirty.get()).toBe(true);
    expect(tabs(after).find((t) => t.id === id)!.dirty).toBe(true);
    expect(after.buffers.recovered.get()).toEqual([]);
  });

  test("a draft without a tab waits in Welcome", async () => {
    const before = await start();
    await before.flush();
    const { b } = await openFile(before, "a.txt");
    b.edit("draft\n");
    await before.buffers.flush();
    before.dispose();

    const after = await start();
    expect(after.buffers.recovered.get().map((r) => r.draft)).toEqual(["draft\n"]);
    expect(kinds(after)).toContain("welcome");
  });

  test("a move to a pop-out restores tabs and drafts", async () => {
    const before = await start();
    const clean = await openFile(before, "b.txt");
    const dirty = await openFile(before, "a.txt");
    dirty.b.edit("draft\n");
    const untitled = before.workspace.open({ kind: "untitled", lang: "sql" });
    before.buffers.openUntitled(untitled, { lang: "sql" }).edit("select 1");
    await before.flush();
    before.dispose();

    const after = await start();
    expect(tabs(after).map((t) => t.id)).toContain(clean.id);
    expect(after.buffers.of(dirty.id)!.text.get()).toBe("draft\n");
    expect(after.buffers.of(untitled)!.text.get()).toBe("select 1");
    expect(after.buffers.counts()).toEqual({ unsaved: 1, untitled: 1 });
  });

  test("restoreTabs off leaves out clean files but keeps drafts", async () => {
    const before = await start();
    await openFile(before, "b.txt");
    (await openFile(before, "a.txt")).b.edit("draft\n");
    await before.flush();
    before.dispose();

    expect(kinds(await start({ "explorer.restoreTabs": false }))).toEqual(["a.txt"]);
  });

  test("a flush with discard brings no draft back", async () => {
    const before = await start();
    const { id, b } = await openFile(before, "a.txt");
    b.edit("draft\n");
    await clock.advance(3000);
    await before.flush({ discard: true });
    before.dispose();

    expect(server.journal.size).toBe(0);
    const after = await start();
    expect(after.buffers.of(id)).toBeUndefined();
    expect(after.buffers.recovered.get()).toEqual([]);
    expect(kinds(after)).toContain("a.txt");
  });

  test("removing a project asks, closes its tabs and drops its rows", async () => {
    const state = await start();
    (await openFile(state, "a.txt")).b.edit("draft\n");
    await clock.advance(3000);

    server.answer({ ok: false });
    expect(await state.removeProject("p1")).toBe(false);
    expect(kinds(state)).toContain("a.txt");

    server.answer({ ok: false, choice: "alt" });
    expect(await state.removeProject("p1")).toBe(true);
    expect(kinds(state)).not.toContain("a.txt");
    expect(server.journal.size).toBe(0);
    expect(server.asked).toEqual(["Unsaved changes", "Unsaved changes"]);
  });

  test("a project removed elsewhere keeps its drafts as untitled tabs", async () => {
    const state = await start();
    await openFile(state, "b.txt");
    const { id, b } = await openFile(state, "a.txt");
    b.edit("draft\n");
    server.removeElsewhere("p1");
    await clock.settle();

    expect(kinds(state)).toEqual(["untitled"]);
    const kept = state.buffers.of(id)!;
    expect(kept.text.get()).toBe("draft\n");
    expect(kept.untitled.get()!.target).toBe("C:/p/a.txt");
    expect(kept.dirty.get()).toBe(true);
    expect([...server.journal.values()].map((r) => r.entry.draft)).toEqual(["draft\n"]);
    expect(server.asked).toEqual([]);
  });
});
