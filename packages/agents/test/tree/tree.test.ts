import { describe, expect, test } from "bun:test";
import { openDb } from "@kedalion/platform/sqlite";
import { agentsMigrations } from "../../src/ext/g5";
import { createTreeStore, nodeKeyOf, projectKeyOf, type TreeSession } from "../../src/ext/g14";

function setup() {
  const db = openDb(":memory:");
  for (const m of agentsMigrations) m.up(db);
  const ui = new Map<string, object>();
  const puts: string[] = [];
  const uiState = {
    get: (k: string) => ({ value: ui.get(k) ?? null }),
    put: (k: string, v: object) => {
      puts.push(k);
      ui.set(k, v);
    },
  };
  return { db, ui, puts, store: createTreeStore({ db, uiState }) };
}

const s = (id: string, project: string, updatedAt: number, status: TreeSession["status"] = "idle", pinned: TreeSession["pinned"] = null): TreeSession => ({ id, project, account: "a", updatedAt, pinned, status });

describe("tree store", () => {
  test("top order: stored first then alphabetical", () => {
    const { store } = setup();
    const sessions = [s("1", "c:/z", 1), s("2", "c:/B", 1), s("3", "c:/a", 1)];
    expect(store.get(sessions).topOrder).toEqual(["c:/a", "c:/B", "c:/z"]);
    store.patch({ op: "moveToFolder", keys: ["c:/z"] }, sessions);
    expect(store.get(sessions).topOrder).toEqual(["c:/z", "c:/a", "c:/B"]);
  });

  test("move project: swap, end is noop, active view refused", () => {
    const { store } = setup();
    const sessions = [s("1", "p/a", 1), s("2", "p/b", 1), s("3", "p/c", 1)];
    const displayed = ["p/a", "p/b", "p/c"];
    const r = store.patch({ op: "move", kind: "project", id: "p/a", dir: 1, displayed }, sessions);
    expect(r.ok).toBe(true);
    expect(r.tree.topOrder).toEqual(["p/b", "p/a", "p/c"]);
    const end = store.patch({ op: "move", kind: "project", id: "p/c", dir: 1, displayed }, sessions);
    expect(end).toMatchObject({ ok: false, error: "noop" });
    store.patch({ op: "view", value: "active" }, sessions);
    expect(store.patch({ op: "move", kind: "project", id: "p/a", dir: -1, displayed }, sessions)).toMatchObject({ ok: false, error: "activeView" });
  });

  test("invalid ops", () => {
    const { store } = setup();
    expect(store.patch({ op: "sort", value: "x" }, []).error).toBe("invalid");
    expect(store.patch({ op: "nope" }, []).error).toBe("invalid");
    expect(store.patch({ op: "move", kind: "project", id: "p", dir: 2, displayed: [] }, []).error).toBe("invalid");
  });

  test("sidebar state goes to ui_state, only when changed", () => {
    const { store, ui, puts } = setup();
    store.patch({ op: "collapse", key: "p/a", collapsed: true }, []);
    store.patch({ op: "sort", value: "recent" }, []);
    expect(ui.get("kedalion.agents.tree")).toEqual({ collapsed: ["p/a"], sort: "recent", view: "normal" });
    const n = puts.length;
    store.patch({ op: "sort", value: "recent" }, []);
    expect(puts.length).toBe(n);
    expect(store.get([]).collapsed).toEqual({ "p/a": true });
    store.patch({ op: "collapse", key: "p/a", collapsed: false }, []);
    expect(store.get([]).collapsed).toEqual({});
  });

  test("folders: create, rename, move, delete", () => {
    const { store } = setup();
    const sessions = [s("1", "p/a", 1), s("2", "p/b", 1)];
    expect(store.patch({ op: "folderCreate", name: "   " }, sessions).error).toBe("noop");
    const long = "x".repeat(100);
    let t = store.patch({ op: "folderCreate", name: `  My   folder ` }, sessions).tree;
    expect(t.folders[0]!.name).toBe("My folder");
    expect(store.patch({ op: "folderCreate", name: long }, sessions).tree.folders[1]!.name.length).toBe(80);
    const id = t.folders[0]!.id;
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(store.patch({ op: "folderRename", id: "zzz", name: "q" }, sessions).error).toBe("noop");
    t = store.patch({ op: "folderRename", id, name: "Work  stuff" }, sessions).tree;
    expect(t.folders[0]!.name).toBe("Work stuff");
    t = store.patch({ op: "moveToFolder", keys: ["p/a", "p/b"], folder: id }, sessions).tree;
    expect(t.folders[0]!.items).toEqual(["p/a", "p/b"]);
    expect(t.topOrder).toEqual([]);
    expect(store.patch({ op: "moveToFolder", keys: ["p/a"], folder: "nope" }, sessions).error).toBe("noop");
    store.patch({ op: "collapse", key: `folder:${id}`, collapsed: true }, sessions);
    const del = store.patch({ op: "folderDelete", id }, sessions);
    expect(del.ok).toBe(true);
    expect(del.tree.topOrder).toEqual(["p/a", "p/b"]);
    expect(del.tree.collapsed[`folder:${id}`]).toBeUndefined();
    expect(del.tree.folders.length).toBe(1);
  });

  test("a project stays in its first folder only", () => {
    const { store, db } = setup();
    db.run("INSERT INTO folder (id, name, position) VALUES ('f1','A',0),('f2','B',1)");
    db.run("INSERT INTO folder_item (kind,key,folder_id,parent,position) VALUES ('project','p/a','f1',NULL,0)");
    db.run("INSERT INTO folder_item (kind,key,folder_id,parent,position) VALUES ('project','p/b','f2',NULL,0)");
    const t = store.get([]);
    expect(t.folders.map((f) => f.items)).toEqual([["p/a"], ["p/b"]]);
    const moved = store.patch({ op: "move", kind: "folder", id: "f1", dir: 1 }, []);
    expect(moved.tree.folders.map((f) => f.id)).toEqual(["f2", "f1"]);
    expect(store.patch({ op: "move", kind: "folder", id: "f1", dir: 1 }, []).error).toBe("noop");
  });

  test("session order: manual, recent, actionable, pins", () => {
    const { store } = setup();
    const sessions = [
      s("old", "p", 1, "idle"),
      s("mid", "p", 2, "running"),
      s("new", "p", 3, "stopped"),
      s("err", "p", 0, "error"),
      s("wait", "p", 0, "needs-you"),
      s("top", "p", 0, "idle", "top"),
      s("bot", "p", 9, "idle", "bottom"),
      s("", "p", 5, "starting"),
    ];
    expect(store.get(sessions).sessionOrder.p).toEqual(["top", "new", "mid", "old", "err", "wait", "bot"]);
    store.patch({ op: "freeze", node: "p", ids: ["old", "mid"] }, sessions);
    expect(store.get(sessions).sessionOrder.p).toEqual(["top", "new", "err", "wait", "old", "mid", "bot"]);
    store.patch({ op: "sort", value: "recent" }, sessions);
    expect(store.get(sessions).sessionOrder.p).toEqual(["top", "new", "mid", "old", "err", "wait", "bot"]);
    store.patch({ op: "sort", value: "actionable" }, sessions);
    expect(store.get(sessions).sessionOrder.p).toEqual(["top", "err", "wait", "mid", "old", "new", "bot"]);
  });

  test("move session swaps with the displayed neighbour; newSession goes first", () => {
    const { store } = setup();
    const sessions = [s("a", "p", 3), s("b", "p", 2), s("c", "p", 1)];
    store.patch({ op: "freeze", node: "p", ids: ["a", "b", "c"] }, sessions);
    const t = store.patch({ op: "move", kind: "session", id: "a", dir: 1, displayed: ["a", "b", "c"] }, sessions).tree;
    expect(t.sessionOrder.p).toEqual(["b", "a", "c"]);
    expect(store.patch({ op: "move", kind: "session", id: "c", dir: 1, displayed: ["b", "a", "c"] }, sessions).error).toBe("noop");
    const n = store.patch({ op: "newSession", project: "p", id: "z" }, [...sessions, s("z", "p", 0)]).tree;
    expect(n.sessionOrder.p![0]).toBe("z");
  });

  test("replaceClearedId puts the new id before the old one (manual only)", () => {
    const { store } = setup();
    const sessions = [s("a", "p", 3), s("b", "p", 2)];
    store.patch({ op: "freeze", node: "p", ids: ["a", "b"] }, sessions);
    store.replaceClearedId("p", "b", "b2");
    expect(store.get([...sessions, s("b2", "p", 1)]).sessionOrder.p).toEqual(["a", "b2", "b"]);
    store.patch({ op: "sort", value: "recent" }, sessions);
    store.replaceClearedId("p", "a", "a2");
    store.patch({ op: "sort", value: "manual" }, sessions);
    expect(store.get([s("a2", "p", 9), s("a", "p", 3)]).sessionOrder.p).toEqual(["a2", "a"]);
  });

  test("node keys with shareProjects off act on the project key", () => {
    const { store } = setup();
    const node = nodeKeyOf("p/a", "acc1");
    expect(projectKeyOf(node)).toBe("p/a");
    const sessions = [s("x", "p/a", 1)];
    store.patch({ op: "freeze", node, ids: ["x"] }, sessions);
    store.patch({ op: "moveToFolder", keys: [node] }, sessions);
    const t = store.get(sessions);
    expect(t.sessionOrder["p/a"]).toEqual(["x"]);
    expect(t.topOrder).toEqual(["p/a"]);
    store.patch({ op: "collapse", key: node, collapsed: true }, sessions);
    expect(store.get(sessions).collapsed[node]).toBe(true);
  });
});
