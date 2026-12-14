import { afterEach, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { createTreeDnd, DRAG_TYPE } from "../../src/dnd/tree-dnd";
import { mountTree, type Tree } from "../../src/tree/view";
import { createFakes, dir, file, osFile } from "./fakes";

useDom();

const DISK = {
  "": [dir("src"), dir("lib"), dir("ext", { kind: "link", target: "dir", external: true }), file("a.ts"), file("b.ts"), file("dead", { kind: "link", outside: true })],
  src: [file("m.ts"), file("n.ts")],
  lib: [file("x.ts")],
  ext: [dir("in", { readOnly: true }), file("e.ts")],
};

let trees: Tree[] = [];
afterEach(() => {
  for (const tree of trees) tree.destroy();
  trees = [];
  document.body.replaceChildren();
});

async function setup(opts: Parameters<typeof createFakes>[1] = {}) {
  const t = createFakes(DISK, opts);
  const dnd = createTreeDnd(t.state, t.files, t.upload);
  const mount = async (project: string) => {
    const host = document.createElement("div");
    document.body.append(host);
    const tree = mountTree(host, t.state, project);
    trees.push(tree);
    const detach = dnd.attach(host, project, tree);
    await tree.settled();
    for (const path of ["src/m.ts", "ext/e.ts"]) await tree.reveal(path);
    await tree.reveal("a.ts");
    await tree.settled();
    const row = (path: string) => [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].find((r) => r.dataset.path === path)!;
    return { host, tree, row, detach };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));

  const data = new Map<string, string>();
  const transfer = { effectAllowed: "", dropEffect: "", setData: (k: string, v: string) => void data.set(k, v), get types() { return [...data.keys()]; } };
  const osTransfer = (entries: FileSystemEntry[]) => ({ dropEffect: "", types: ["Files"], items: entries.map((e) => ({ kind: "file", webkitGetAsEntry: () => e })) });
  const fire = (el: Element, type: string, dataTransfer: object = transfer, init: { ctrlKey?: boolean } = {}) => {
    const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer, ctrlKey: false, altKey: false, button: 0, relatedTarget: null, ...init });
    el.dispatchEvent(e);
    return e;
  };
  /** Over and drop on one row; resolves the drop effect shown before the drop. */
  const drop = async (el: Element, dataTransfer: { dropEffect: string } = transfer, init: { ctrlKey?: boolean } = {}) => {
    fire(el, "dragover", dataTransfer, init);
    const effect = dataTransfer.dropEffect;
    fire(el, "drop", dataTransfer, init);
    await settle();
    return effect;
  };
  return { ...t, mount, settle, data, transfer, osTransfer, fire, drop };
}

describe("rows", () => {
  test("a drop on a folder moves, on a file it goes to the file's folder", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    t.fire(row("a.ts"), "dragstart");
    expect(t.data.get("text/plain")).toBe("a.ts");
    expect(await t.drop(row("lib"))).toBe("move");
    t.fire(row("a.ts"), "dragstart");
    await t.drop(row("src/m.ts"));
    expect(t.log).toEqual([
      ["transfer", "move", "p", ["a.ts"], { project: "p", path: "lib" }],
      ["transfer", "move", "p", ["a.ts"], { project: "p", path: "src" }],
    ]);
    expect(t.asked).toEqual([]);
  });

  test("Ctrl copies, also into the same folder, without a question", async () => {
    const t = await setup({ settings: { "explorer.confirmDragDrop": true } });
    const { row } = await t.mount("p");
    t.fire(row("src/m.ts"), "dragstart");
    expect(await t.drop(row("src"), t.transfer, { ctrlKey: true })).toBe("copy");
    expect(t.log).toEqual([["transfer", "copy", "p", ["src/m.ts"], { project: "p", path: "src" }]]);
    expect(t.asked).toEqual([]);
  });

  test("the selection moves together; a row outside it moves alone", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    row("a.ts").click();
    row("b.ts").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    t.fire(row("b.ts"), "dragstart");
    await t.drop(row("lib"));
    t.fire(row("src/n.ts"), "dragstart");
    await t.drop(row("lib"));
    expect(t.log.map((l) => l[3])).toEqual([["a.ts", "b.ts"], ["src/n.ts"]]);
  });

  test("confirmDragDrop asks before a move", async () => {
    const t = await setup({ settings: { "explorer.confirmDragDrop": true }, answers: [{ ok: false }, { ok: true }] });
    const { row } = await t.mount("p");
    for (const target of ["lib", "lib"]) {
      t.fire(row("a.ts"), "dragstart");
      await t.drop(row(target));
    }
    expect(t.asked.map((q) => q.message)).toEqual(["Move a.ts into lib?", "Move a.ts into lib?"]);
    expect(t.log).toHaveLength(1);
  });

  test("a folder does not go into itself, and a move needs another folder", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    t.fire(row("src"), "dragstart");
    expect(await t.drop(row("src"))).toBe("none");
    t.fire(row("src"), "dragstart");
    expect(await t.drop(row("src/m.ts"), t.transfer, { ctrlKey: true })).toBe("none");
    t.fire(row("a.ts"), "dragstart");
    expect(await t.drop(row(""))).toBe("none");
    expect(t.log).toEqual([]);
  });

  test("read-only targets refuse, read-only rows do not move", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    for (const path of ["ext", "ext/in", "ext/e.ts", "dead"]) {
      t.fire(row("a.ts"), "dragstart");
      expect(await t.drop(row(path))).toBe("none");
    }
    expect(t.notices).toEqual(Array(4).fill("This item is read-only."));
    expect(t.fire(row("ext/in"), "dragstart").defaultPrevented).toBe(true);
    expect(t.log).toEqual([]);
  });

  test("a drag goes from one project's tree to the other's", async () => {
    const t = await setup();
    const p = await t.mount("p");
    const q = await t.mount("q");
    t.fire(p.row("a.ts"), "dragstart");
    await t.drop(q.row(""));
    expect(t.log).toEqual([["transfer", "move", "p", ["a.ts"], { project: "q", path: "" }]]);
  });

  test("a closed folder is marked and opens after the hover; leaving clears the mark", async () => {
    const t = await setup();
    const { host, row } = await t.mount("p");
    t.fire(row("a.ts"), "dragstart");
    t.fire(row("lib"), "dragover");
    expect(row("lib").hasAttribute("data-drop")).toBe(true);
    await new Promise((r) => setTimeout(r, 560));
    expect(row("lib").getAttribute("aria-expanded")).toBe("true");
    t.fire(row("lib"), "dragover");
    t.fire(host, "dragleave");
    expect(host.querySelector("[data-drop]")).toBeNull();
  });

  test("a detached tree takes no drop", async () => {
    const t = await setup();
    const { row, detach } = await t.mount("p");
    detach();
    expect(t.fire(row("lib"), "dragover", t.osTransfer([])).defaultPrevented).toBe(false);
  });
});

describe("OS files", () => {
  test("a drop uploads into the folder and selects the new file", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    expect(await t.drop(row("lib"), t.osTransfer([osFile("new.ts")]))).toBe("copy");
    expect(t.sent("upload")).toEqual(["lib/new.ts"]);
    expect(t.notices).toEqual(["Added new.ts"]);
  });

  test("a read-only folder refuses, and the browser does not open the file", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    const data = t.osTransfer([osFile("new.ts")]);
    expect(t.fire(row("ext"), "dragover", data).defaultPrevented).toBe(true);
    expect(await t.drop(row("ext/in"), data)).toBe("none");
    expect(t.sent("upload")).toEqual([]);
    expect(t.notices).toEqual(["This item is read-only."]);
  });
});

describe("drag out", () => {
  const press = async (t: Awaited<ReturnType<typeof setup>>, el: Element) => {
    t.fire(el, "pointerdown");
    await t.settle();
    t.data.clear();
    t.fire(el, "dragstart");
    return t.data.get("DownloadURL");
  };

  test("a file carries a ticket, once and while it is fresh", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    expect(await press(t, row("a.ts"))).toEndWith("/api/fs/download?t=t%201");
    expect(t.data.has(DRAG_TYPE)).toBe(true);
    t.data.clear();
    t.fire(row("a.ts"), "dragstart");
    expect(t.data.has("DownloadURL")).toBe(false);
    t.fire(row("a.ts"), "pointerdown");
    await t.settle();
    t.clock.now += 50_000;
    t.fire(row("a.ts"), "dragstart");
    expect(t.data.has("DownloadURL")).toBe(false);
    expect(t.sent("files.downloadTicket")).toHaveLength(2);
  });

  test("a folder asks for no ticket", async () => {
    const t = await setup();
    const { row } = await t.mount("p");
    expect(await press(t, row("lib"))).toBeUndefined();
    expect(t.sent("files.downloadTicket")).toEqual([]);
  });
});
