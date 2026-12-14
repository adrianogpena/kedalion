import { afterEach, describe, expect, test } from "bun:test";
import { createPageWatch, rootsChanged, setWatchSource, type PageWatch } from "../src/page-watch";
import type { Batch } from "../src/topics";

let last: PageWatch | undefined;
afterEach(() => {
  last?.watch("files.changes", 0);
  setWatchSource(undefined);
});

function setup(ids = ["a", "r1"]) {
  const roots = ids.map((id) => ({ id, path: `/${id}` }));
  const log: string[] = [];
  const batches: Batch[] = [];
  const source = {
    roots: async () => roots.map((r) => ({ ...r })),
    acquire: (id: string) => {
      log.push(`+${id}`);
      return () => void log.push(`-${id}`);
    },
  };
  setWatchSource(undefined);
  const pages = createPageWatch({ publish: (b) => void batches.push(b) });
  last = pages;
  setWatchSource(source);
  return { pages, roots, log, batches, source };
}

const overflow = (project: string): Batch => ({ project, changes: [], overflow: true });

describe("page watch", () => {
  test("the first subscriber holds every root and the last one releases them", async () => {
    const { pages, log, batches } = setup();
    pages.watch("toast", 1);
    pages.watch("files.changes", 1);
    await pages.sync();
    expect(log).toEqual(["+a", "+r1"]);
    expect(batches).toEqual([overflow("a"), overflow("r1")]);

    pages.watch("files.changes", 2);
    await pages.sync();
    expect(log).toHaveLength(2);
    expect(batches).toHaveLength(4);

    pages.watch("files.changes", 1);
    expect(log).toHaveLength(2);
    pages.watch("files.changes", 0);
    expect(log.slice(2)).toEqual(["-a", "-r1"]);
  });

  test("roots added, removed or moved while subscribed follow", async () => {
    const { pages, roots, log, batches } = setup(["a"]);
    pages.watch("files.changes", 1);
    await pages.sync();

    roots.push({ id: "b", path: "/b" });
    rootsChanged();
    await pages.sync();
    expect(log).toEqual(["+a", "+b"]);

    roots.splice(0, 1);
    roots[0]!.path = "/moved";
    await pages.sync();
    expect(log.slice(2)).toEqual(["-a", "-b", "+b"]);
    expect(batches).toEqual([overflow("a")]);
  });

  test("nothing is held without a subscriber", async () => {
    const { pages, log } = setup();
    await pages.sync();
    pages.watch("files.changes", 1);
    pages.watch("files.changes", 0);
    await pages.sync();
    expect(log).toEqual([]);
  });

  test("a subscriber that came before the files module is served when it starts", async () => {
    const { pages, log, batches, source } = setup(["a"]);
    setWatchSource(undefined);
    pages.watch("files.changes", 1);
    await pages.sync();
    expect(batches).toEqual([]);
    setWatchSource(source);
    await pages.sync();
    expect(log).toEqual(["+a"]);
    expect(batches).toEqual([overflow("a")]);
  });
});
