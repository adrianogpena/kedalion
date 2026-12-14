import { afterEach, describe, expect, test } from "bun:test";
import type { FsEntry } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { createFileActions, type FileActions } from "../../src/actions/files";
import { baseName, isUnder, join, parentOf } from "../../src/actions/paths";
import { createUiState } from "../../src/state/ui";
import type { Tree } from "../../src/tree/view";
import type { ExplorerState, FileRef, NameList, Route } from "../../src/types";

useDom();

const START = ["src/", "src/m.ts", "src/deep/", "src/deep/x.ts", "lib/", "lib/a.ts", "one/", "one/two/", "a.ts", "b.txt", "pack.tar.gz"];
const fail = (code: string): never => {
  throw Object.assign(new Error(`text of ${code}`), { code });
};

/** In-memory `files.*`: paths of one project, folders end in `/`. */
function createDisk(paths: string[]) {
  const all = new Map<string, "file" | "dir">(paths.map((p) => (p.endsWith("/") ? [p.slice(0, -1), "dir"] : [p, "file"])));
  const entry = (path: string): FsEntry & { etag: string } => ({ name: baseName(path), kind: all.get(path)!, size: 1, mtime: 1, etag: "e" });
  const need = (path: string) => all.has(path) || fail("fileNotFound");
  const free = (path: string) => {
    const dot = all.get(path) === "dir" ? -1 : baseName(path).lastIndexOf(".");
    const ext = dot > 0 ? baseName(path).slice(dot) : "";
    let to = path;
    for (let n = 1; all.has(to); n++) to = `${path.slice(0, path.length - ext.length)} copy${n > 1 ? ` ${n}` : ""}${ext}`;
    return to;
  };
  const remove = (path: string) => [...all.keys()].forEach((p) => isUnder(p, path) && all.delete(p));
  const place = (from: string, to: string, keep: boolean) => {
    const found = [...all].filter(([p]) => isUnder(p, from));
    if (!keep) remove(from);
    for (const [p, kind] of found) all.set(to + p.slice(from.length), kind);
  };
  const routes: Record<string, (i: any) => unknown> = {
    "files.list": (i) => ({ entries: [...all.keys()].filter((p) => p && parentOf(p) === i.path).map(entry) }),
    "files.stat": (i) => (need(i.path), entry(i.path)),
    "files.create": (i) => {
      if (all.has(i.path)) fail("exists");
      for (let d = parentOf(i.path); d; d = parentOf(d)) all.set(d, "dir");
      all.set(i.path, i.kind);
      return entry(i.path);
    },
    "files.rename": (i) => {
      need(i.path);
      const to = join(parentOf(i.path), i.name);
      if (all.has(to)) fail("exists");
      place(i.path, to, false);
      return entry(to);
    },
    "files.move": (i) => {
      need(i.from);
      let to = i.to;
      if (all.has(to)) {
        if (!i.onExisting) fail("exists");
        if (i.onExisting === "replace") remove(to);
        else to = free(to);
      }
      place(i.from, to, false);
      return entry(to);
    },
    "files.copy": (i) => {
      need(i.from);
      const to = free(i.to);
      place(i.from, to, true);
      return entry(to);
    },
    "files.delete": (i) => {
      if (i.paths.length > 1) fail("multiDeleteOff");
      need(i.paths[0]);
      remove(i.paths[0]);
      return { ok: true };
    },
    "files.extract": (i) => (all.has(i.to) ? fail("exists") : all.set(i.to, "dir"), { path: i.to }),
    "files.compress": (i) => {
      const path = `${i.paths[0]}.${i.format}`;
      all.set(path, "file");
      return { path, name: baseName(path) };
    },
    "files.reveal": () => ({ ok: true }),
    "files.open": () => fail("openRefused"),
    "files.editors.list": () => [{ id: "vscode", name: "VS Code", path: "C:/code.exe", custom: false }],
    "files.editors.open": () => ({ ok: true }),
    "browser.openFile": () => ({ tab: "1", reuse: false }),
    "git.status": () => ({ branch: "main", ahead: 0, behind: 0, files: [] }),
  };
  return { all, routes };
}

let files: FileActions | undefined;
let tree: Tree | undefined;
afterEach(() => {
  tree?.destroy();
  files?.dispose();
  tree = files = undefined;
  document.body.replaceChildren();
});

type Answer = { ok: boolean; value?: string; choice?: "alt" };

async function setup(opts: { settings?: Record<string, unknown>; answers?: Answer[]; dirty?: string[] } = {}) {
  const disk = createDisk(START);
  const calls: [string, any][] = [];
  const notices: string[] = [];
  const errors: string[] = [];
  const asked: any[] = [];
  const tabs: [string, ...unknown[]][] = [];
  const toasts: string[] = [];
  const copied: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const project = { id: "p", path: "C:\\p", name: "Proj", position: 0 };
  const stored = new Map<string, unknown>();
  const state = {
    deps: {
      call: async (name: string, input: any) => {
        calls.push([name, input]);
        return (disk.routes[name] ?? (() => fail("noRoute")))(input);
      },
      setting: (key: string) => opts.settings?.[key],
      ask: { confirm: async (q: any) => (asked.push(q), answers.shift() ?? { ok: false }) },
      notify: { notice: (t: string) => void notices.push(t), errorBar: (_: string, t?: string) => void (t && errors.push(t)) },
    },
    ui: createUiState({ load: async (k) => stored.get(k), save: (k, v) => void stored.set(k, v), flush: async () => {} }),
    projects: { list: signal([project]), loaded: signal(true), get: () => project },
    changes: { on: () => () => {}, own: () => {} },
    names: { of: () => signal<NameList>({ entries: [], at: 1, loading: false }), ensure: async () => {}, invalidate: () => {} },
    workspace: {
      compareWith: signal<FileRef | undefined>(undefined),
      activeRoute: () => undefined,
      openFile: (ref: FileRef) => void tabs.push(["open", ref.path]),
      open: (route: Route) => void tabs.push(["route", route]),
      moved: (from: FileRef, to: FileRef) => void tabs.push(["moved", from.path, to.path]),
      deleted: (ref: FileRef) => void tabs.push(["deleted", ref.path]),
      dirtyUnder: (ref: FileRef) => (opts.dirty ?? []).filter((p) => isUnder(p, ref.path)).length,
    },
  } as unknown as ExplorerState;
  files = createFileActions(state, {
    os: "win",
    progress: { toast: (t) => void toasts.push(t.text), dismissToast: () => void toasts.push("-") },
    copyText: async (t) => (copied.push(t), true),
    showBrowser: () => void tabs.push(["browser"]),
  });
  const host = document.createElement("div");
  document.body.append(host);
  tree = files.mountTree(host, "p");
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await tree!.settled();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  await settle();

  const focus = async (path: string) => {
    await tree!.reveal(path, { focus: true });
    await settle();
  };
  const key = async (name: string, init: KeyboardEventInit = {}) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
    await settle();
  };
  const input = () => host.querySelector<HTMLInputElement>(".nc-tree-new input");
  const type = async (value: string) => {
    input()!.value = value;
    await key("Enter");
  };
  const menu = async (path: string, label: string) => {
    await focus(path);
    const row = [...host.querySelectorAll<HTMLElement>(".nc-tree-row")].find((r) => r.dataset.path === path)!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    const item = [...document.querySelectorAll<HTMLButtonElement>(".nc-menu-item")].find((b) => b.textContent!.startsWith(label))!;
    item.click();
    await settle();
  };
  const sent = (route: string) => calls.filter(([name]) => name === route).map(([, i]) => i);
  const undo = async () => {
    await files!.undo();
    await settle();
  };
  return { disk, host, notices, errors, asked, tabs, toasts, copied, focus, key, input, type, menu, sent, undo, settle };
}

const YES = { ok: true };

describe("create and rename", () => {
  test("a new file goes under the focused file's folder, opens, and undo deletes the first new folder", async () => {
    const t = await setup({ answers: [YES] });
    await t.focus("src/m.ts");
    await files!.create(tree!, "p", "file");
    await t.settle();
    await t.type("n1/n2\\f.ts");
    expect(t.sent("files.create")).toEqual([{ root: "p", path: "src/n1/n2/f.ts", kind: "file" }]);
    expect(t.tabs).toContainEqual(["open", "src/n1/n2/f.ts"]);
    expect(t.input()).toBeNull();
    await t.undo();
    expect(t.sent("files.delete")).toEqual([{ root: "p", paths: ["src/n1"] }]);
    expect(t.disk.all.has("src/n1")).toBe(false);
    expect(t.tabs).toContainEqual(["deleted", "src/n1"]);
  });

  test("a bad or taken name shows at the input and stays", async () => {
    const t = await setup();
    await t.menu("a.ts", "New folder");
    await t.type("x/../y");
    expect(t.host.querySelector(".ex-err")!.textContent).toBe("This name is not valid.");
    expect(t.sent("files.create")).toEqual([]);
    await t.type("src");
    expect(t.host.querySelector(".ex-err")!.textContent).toBe("text of exists");
    expect(t.errors).toEqual([]);
  });

  test("in a folder joined with its only child the name is asked in a dialog", async () => {
    const t = await setup({ answers: [{ ok: true, value: ".." }, { ok: true, value: "f.ts" }] });
    await t.menu("one", "New file");
    expect(t.asked.map((q) => q.message)).toEqual(["", "This name is not valid."]);
    expect(t.disk.all.get("one/f.ts")).toBe("file");
  });

  test("F2 renames, the tabs follow, and undo renames back", async () => {
    const t = await setup();
    await t.focus("lib/a.ts");
    await t.key("F2");
    expect(t.input()!.value).toBe("a.ts");
    await t.type("z.ts");
    expect(t.sent("files.rename")).toEqual([{ root: "p", path: "lib/a.ts", name: "z.ts" }]);
    expect(t.tabs).toContainEqual(["moved", "lib/a.ts", "lib/z.ts"]);
    await t.undo();
    expect(t.sent("files.rename")[1]).toEqual({ root: "p", path: "lib/z.ts", name: "a.ts" });
    expect(t.tabs).toContainEqual(["moved", "lib/z.ts", "lib/a.ts"]);
    expect(t.notices.at(-1)).toBe("Undone: Renamed z.ts");
  });

  test("an unchanged name sends nothing", async () => {
    const t = await setup();
    await t.focus("a.ts");
    await t.key("F2");
    await t.type("a.ts");
    expect(t.sent("files.rename")).toEqual([]);
    expect(t.input()).toBeNull();
  });
});

describe("delete", () => {
  test("asks, and a declined question keeps the file", async () => {
    const t = await setup({ answers: [{ ok: false }, YES] });
    await t.focus("a.ts");
    await t.key("Delete");
    expect(t.asked[0]).toMatchObject({ title: "Delete a.ts?", danger: true });
    expect(t.sent("files.delete")).toEqual([]);
    await t.key("Delete");
    expect(t.sent("files.delete")).toEqual([{ root: "p", paths: ["a.ts"] }]);
    expect(t.tabs).toEqual([["deleted", "a.ts"]]);
    expect(t.notices).toEqual(["Moved a.ts to the Recycle Bin"]);
    await t.undo();
    expect(t.notices.at(-1)).toBe("Nothing to undo.");
  });

  test("confirmDelete off skips the question unless an open tab is dirty", async () => {
    const t = await setup({ settings: { "explorer.confirmDelete": false }, dirty: ["src/m.ts"], answers: [YES] });
    await t.menu("a.ts", "Delete");
    expect(t.asked).toEqual([]);
    await t.menu("src", "Delete");
    expect(t.asked[0].message).toContain("1 open file has unsaved changes that will be lost.");
    expect(t.sent("files.delete").map((i) => i.paths)).toEqual([["a.ts"], ["src"]]);
  });
});

describe("copy, cut and paste", () => {
  test("copy and paste uses files.copy; undo deletes one path per call", async () => {
    const t = await setup({ settings: { "explorer.confirmDelete": false } });
    await files!.transfer("copy", "p", ["a.ts", "b.txt"], { project: "p", path: "lib" });
    expect(t.sent("files.copy")).toEqual([
      { root: "p", from: "a.ts", to: "lib/a.ts" },
      { root: "p", from: "b.txt", to: "lib/b.txt" },
    ]);
    expect(t.disk.all.has("lib/a copy.ts")).toBe(true);
    await t.undo();
    expect(t.sent("files.delete").map((i) => i.paths)).toEqual([["lib/a copy.ts"], ["lib/b.txt"]]);
  });

  test("cut and paste moves once; a paste into its own folder is ignored", async () => {
    const t = await setup();
    await t.focus("b.txt");
    await t.key("x", { ctrlKey: true });
    await t.key("v", { ctrlKey: true });
    expect(t.sent("files.move")).toEqual([]);
    await t.focus("lib");
    await t.key("v", { ctrlKey: true });
    expect(t.sent("files.move")).toEqual([{ root: "p", from: "b.txt", to: "lib/b.txt" }]);
    expect(t.tabs).toContainEqual(["moved", "b.txt", "lib/b.txt"]);
    await t.key("v", { ctrlKey: true });
    expect(t.notices.at(-1)).toBe("Nothing to paste.");
    await t.key("z", { ctrlKey: true });
    expect(t.sent("files.move")[1]).toEqual({ root: "p", from: "lib/b.txt", to: "b.txt" });
  });

  test("a taken name asks once for all; Replace closes the replaced file's tabs first", async () => {
    const t = await setup({ answers: [{ ok: true, choice: "alt" }, YES] });
    t.disk.all.set("lib/b.txt", "file");
    await files!.transfer("move", "p", ["a.ts", "b.txt"], { project: "p", path: "lib" });
    expect(t.asked.map((q) => q.title)).toEqual(["Name already in use", "Do this for all conflicts?"]);
    expect(t.sent("files.move").filter((i) => i.onExisting)).toEqual([
      { root: "p", from: "a.ts", to: "lib/a.ts", onExisting: "replace" },
      { root: "p", from: "b.txt", to: "lib/b.txt", onExisting: "replace" },
    ]);
    expect(t.tabs.slice(0, 2)).toEqual([["deleted", "lib/a.ts"], ["moved", "a.ts", "lib/a.ts"]]);
  });

  test("cancel stops the batch and keeps what was moved undoable", async () => {
    const t = await setup({ answers: [{ ok: false }] });
    const moved = await files!.transfer("move", "p", ["b.txt", "a.ts", "src"], { project: "p", path: "lib" });
    expect(moved).toEqual(["lib/b.txt"]);
    expect(t.disk.all.has("a.ts") && t.disk.all.has("src")).toBe(true);
    await t.undo();
    expect(t.disk.all.has("b.txt")).toBe(true);
  });

  test("a move with unsaved changes asks; declined, nothing moves", async () => {
    const t = await setup({ dirty: ["src/m.ts"], answers: [{ ok: false }] });
    await files!.transfer("move", "p", ["src"], { project: "p", path: "lib" });
    expect(t.asked[0].title).toBe("Unsaved changes");
    expect(t.sent("files.move")).toEqual([]);
  });

  test("another project passes toRoot, and the undo brings it back", async () => {
    const t = await setup();
    await files!.transfer("move", "p", ["b.txt"], { project: "q", path: "z" });
    expect(t.sent("files.move")[0]).toEqual({ root: "p", from: "b.txt", to: "z/b.txt", toRoot: "q" });
    await t.undo();
    expect(t.sent("files.move")[1]).toEqual({ root: "q", from: "z/b.txt", to: "b.txt", toRoot: "p" });
  });

  test("Duplicate copies into the same folder", async () => {
    const t = await setup();
    await t.menu("lib/a.ts", "Duplicate");
    expect(t.sent("files.copy")).toEqual([{ root: "p", from: "lib/a.ts", to: "lib/a.ts" }]);
    expect(t.disk.all.has("lib/a copy.ts")).toBe(true);
  });
});

describe("undo", () => {
  test("keeps the last 20 operations", async () => {
    const t = await setup({ settings: { "explorer.confirmDelete": false } });
    for (let i = 0; i < 21; i++) await files!.transfer("copy", "p", ["a.ts"], { project: "p", path: "lib" });
    for (let i = 0; i < 21; i++) await files!.undo();
    expect(t.sent("files.delete")).toHaveLength(20);
    expect(t.disk.all.has("lib/a copy.ts")).toBe(true);
    expect(t.notices.at(-1)).toBe("Nothing to undo.");
  });

  test("a failed undo stays on the stack; one whose file is gone does not", async () => {
    const t = await setup();
    await files!.transfer("move", "p", ["b.txt"], { project: "p", path: "lib" });
    t.disk.all.set("b.txt", "file");
    await t.undo();
    expect(t.errors).toEqual(["text of exists"]);
    t.disk.all.delete("b.txt");
    t.disk.all.delete("lib/b.txt");
    await t.undo();
    expect(t.errors).toEqual(["text of exists", "text of fileNotFound"]);
    await t.undo();
    expect(t.notices.at(-1)).toBe("Nothing to undo.");
  });

  test("a declined undo keeps the operation", async () => {
    const t = await setup({ answers: [{ ok: false }, YES] });
    await files!.transfer("copy", "p", ["b.txt"], { project: "p", path: "lib" });
    await t.undo();
    expect(t.sent("files.delete")).toEqual([]);
    await t.undo();
    expect(t.sent("files.delete")).toEqual([{ root: "p", paths: ["lib/b.txt"] }]);
  });
});

describe("archives and other programs", () => {
  test("Extract here picks a free folder beside the archive and shows progress", async () => {
    const t = await setup();
    t.disk.all.set("pack", "dir");
    await t.menu("pack.tar.gz", "Extract here");
    expect(t.sent("files.extract")).toEqual([{ root: "p", path: "pack.tar.gz", to: "pack copy" }]);
    expect(t.toasts).toEqual(["Extracting pack.tar.gz…", "-"]);
    expect(t.notices.at(-1)).toBe("Extracted pack.tar.gz to pack copy");
  });

  test("Extract to asks with the free name and refuses a path out of the folder", async () => {
    const t = await setup({ answers: [{ ok: true, value: "../out" }, { ok: true, value: "lib/out" }] });
    await t.menu("pack.tar.gz", "Extract to");
    expect(t.asked.map((q) => q.input.value)).toEqual(["pack", "../out"]);
    expect(t.sent("files.extract")[0].to).toBe("lib/out");
  });

  test("Compress sends the format and names the result", async () => {
    const t = await setup();
    await t.menu("lib", "Compress to 7z");
    expect(t.sent("files.compress")).toEqual([{ root: "p", paths: ["lib"], format: "7z" }]);
    expect(t.notices.at(-1)).toBe("Created lib.7z");
  });

  test("editor, file manager, browser and default app", async () => {
    const t = await setup({ dirty: ["b.txt"] });
    await t.menu("lib/a.ts", "Open in VS Code");
    await files!.openInEditor("vscode", { project: "p", path: "a.ts" }, 7);
    expect(t.sent("files.editors.open")).toEqual([
      { editor: "vscode", root: "p", path: "lib/a.ts" },
      { editor: "vscode", root: "p", path: "a.ts", line: 7 },
    ]);
    await t.menu("lib", "Reveal in File Explorer");
    expect(t.sent("files.reveal")).toEqual([{ root: "p", path: "lib" }]);
    await t.menu("b.txt", "Open in Kedalion browser");
    expect(t.sent("browser.openFile")).toEqual([{ root: "p", path: "b.txt" }]);
    expect(t.tabs).toContainEqual(["browser"]);
    expect(t.notices.at(-1)).toBe("Opened the saved file; unsaved changes are not shown.");
    await t.menu("b.txt", "Open with default app");
    expect(t.errors).toEqual(["text of openRefused"]);
  });

  test("copies the full and the relative path", async () => {
    const t = await setup();
    await t.menu("lib/a.ts", "Copy full path");
    await t.menu("lib/a.ts", "Copy relative path");
    expect(t.copied).toEqual(["C:\\p\\lib\\a.ts", "lib/a.ts"]);
  });
});
