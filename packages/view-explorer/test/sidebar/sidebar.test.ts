import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { FsEntry, Project, SearchHit } from "@kedalion/contract/explorer";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import type { Sidebar } from "../../src/sidebar";
import { createProjects } from "../../src/state/projects";
import { createUiState } from "../../src/state/ui";
import type { ExplorerState, ExplorerUi, NameList, Route } from "../../src/types";

useDom();

let mountSidebar: typeof import("../../src/sidebar").mountSidebar;
let mountTree: typeof import("../../src/tree/view").mountTree;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-sidebar" as string);
  ({ mountSidebar } = await import("../../src/sidebar"));
  ({ mountTree } = await import("../../src/tree/view"));
});

const file = (name: string): FsEntry => ({ name, kind: "file", size: 1, mtime: 1 });
const DISK: Record<string, FsEntry[]> = { "": [{ name: "src", kind: "dir", size: 0, mtime: 1 }, file("a.ts"), file("b.txt")], src: [file("main.ts"), file("z.txt")] };
const NAMES: SearchHit[] = [
  { path: "src", kind: "dir" },
  { path: "src/main.ts", kind: "file" },
  { path: "src/z.txt", kind: "file" },
  { path: "a.ts", kind: "file" },
  { path: "b.txt", kind: "file" },
];

let sidebar: Sidebar | undefined;
afterEach(() => {
  sidebar?.destroy();
  sidebar = undefined;
  document.body.replaceChildren();
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(opts: { projects?: string[]; ui?: Partial<ExplorerUi>; route?: Route; folder?: string; closeOk?: boolean; fail?: Record<string, string> } = {}) {
  let projects: Project[] = (opts.projects ?? ["p1", "p2", "p3"]).map((id, position) => ({ id, path: `C:/${id}`, name: `Proj ${id}`, position }));
  const calls: [string, any][] = [];
  const asked: any[] = [];
  const notices: string[] = [];
  const errors: string[] = [];
  const detached: string[] = [];
  const settings = signal<Record<string, unknown>>({});
  const names = signal<NameList>({ entries: NAMES, at: 1, loading: false });
  let topic: (data: unknown) => void = () => {};
  const publish = () => topic([...projects]);

  const call = async (name: string, input: any): Promise<unknown> => {
    if (name === "files.list") return { entries: DISK[input.path] ?? [] };
    if (name === "git.status") return { branch: "main", ahead: 0, behind: 0, files: [] };
    if (name === "projects.list") return { projects };
    calls.push([name, input]);
    const error = opts.fail?.[name];
    if (error) throw new Error(error);
    if (name === "projects.create") {
      const project = { id: "new", position: projects.length, ...input };
      projects = [...projects, project];
      setTimeout(publish, 0);
      return project;
    }
    if (name === "projects.update") {
      projects = projects.map((p) => (p.id === input.id ? { ...p, ...input } : p));
      publish();
      return projects.find((p) => p.id === input.id);
    }
    if (name === "projects.delete") projects = projects.filter((p) => p.id !== input.id);
    if (name === "projects.order") projects = input.ids.map((id: string) => projects.find((p) => p.id === id)!);
    publish();
    return name === "projects.order" ? { projects } : { ok: true };
  };
  const deps = {
    call,
    onTopic: (_: string, fn: (data: unknown) => void) => ((topic = fn), () => {}),
    setting: (key: string) => settings.get()[key],
    ask: {
      confirm: async (q: unknown) => (asked.push(q), { ok: true }),
      file: async (q: unknown) => (asked.push(q), opts.folder),
    },
    notify: { notice: (t: string) => void notices.push(t), errorBar: (_: string, t?: string) => void (t && errors.push(t)) },
    now: () => 1,
  };
  const ui = createUiState({ load: async () => opts.ui, save: () => {}, flush: async () => {} });
  const store = createProjects(deps as never);
  const state = {
    deps,
    ui,
    projects: store,
    changes: { on: () => () => {}, own: () => {} },
    names: { of: () => names, ensure: async () => {}, invalidate: () => {} },
    workspace: { layout: signal({}), maximized: signal<string | undefined>(undefined), activeRoute: () => opts.route, openFile: () => "t" },
    async removeProject(id: string) {
      if (opts.closeOk === false) return false;
      ui.forget(id);
      await store.remove(id);
      return true;
    },
  } as unknown as ExplorerState;

  const host = document.createElement("div");
  const work = document.createElement("main");
  document.body.append(host);
  sidebar = mountSidebar(host, work, state, {
    files: { mountTree: (el, project, hooks) => mountTree(el, state, project, hooks), create: async (_, project, kind) => void calls.push(["create", { project, kind }]) },
    dnd: { attach: (_, project) => () => void detached.push(project) },
  });
  await settle();

  const $$ = <T extends HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
  const heads = () => $$(".ex-tree").filter((el) => !el.closest("[hidden]"));
  const click = async (el: HTMLElement | undefined) => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await settle();
  };
  const act = (name: string, at = 0) => click(heads()[at]!.querySelector<HTMLElement>(`[data-act="${name}"]`)!);
  const item = (label: string) => click($$(".nc-menu-item").find((el) => el.textContent!.includes(label)));
  const key = async (el: Element, name: string, init: KeyboardEventInit = {}) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
    await settle();
  };
  const type = async (el: HTMLInputElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  };
  return {
    state,
    host,
    work,
    calls,
    asked,
    notices,
    errors,
    detached,
    settings,
    names,
    $$,
    heads,
    click,
    act,
    item,
    key,
    type,
    sent: (route: string) => calls.filter(([name]) => name === route).map(([, input]) => input),
    shown: () => heads().map((el) => el.querySelector(".ex-pick span")!.textContent),
    paths: (at = 0) => [...heads()[at]!.querySelectorAll<HTMLElement>(".nc-tree-row")].map((r) => r.dataset.path),
    find: (at = 0) => heads()[at]!.querySelector<HTMLInputElement>(".ex-find input")!,
    status: (at = 0) => heads()[at]!.querySelector(".ex-find small")!.textContent,
    panes: () => [...host.querySelector(".ex-split")!.children].filter((el) => el.classList.contains("nc-split-pane")) as HTMLElement[],
  };
}

describe("sidebar projects", () => {
  test("without a project offers to add one, and shows the new project", async () => {
    const t = await setup({ projects: [], folder: "C:/work/site" });
    expect(t.shown()).toEqual([]);
    expect(t.host.querySelector(".nc-empty")!.textContent).toContain("No projects");

    await t.click(t.host.querySelector<HTMLElement>(".nc-empty button")!);
    await t.click(t.$$('[data-act="browse"]')[0]);
    expect(t.asked[0]).toMatchObject({ mode: "folder", purpose: "project-folder" });
    expect(t.$$<HTMLInputElement>("#ex-pf-name")[0]!.value).toBe("site");
    t.$$("dialog form")[0]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();

    expect(t.sent("projects.create")).toEqual([{ name: "site", path: "C:/work/site" }]);
    expect(t.$$("dialog")).toHaveLength(0);
    expect(t.shown()).toEqual(["site"]);
    expect(t.notices).toEqual(["Added project site"]);
  });

  test("the form asks for a folder and shows a refusal", async () => {
    const t = await setup({ folder: "C:/x", fail: { "projects.create": "The path must be an existing folder." } });
    await t.act("pick");
    await t.item("Add project");
    const submit = async () => {
      t.$$("dialog form")[0]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    };
    const error = () => t.$$("dialog .nc-field-error")[0]!.textContent;
    await submit();
    expect(error()).toBe("The name must have 1 to 80 characters.");
    await t.type(t.$$<HTMLInputElement>("#ex-pf-name")[0]!, "X");
    await submit();
    expect(error()).toBe("Choose the folder with Browse.");
    expect(t.sent("projects.create")).toEqual([]);
    await t.click(t.$$('[data-act="browse"]')[0]);
    await submit();
    expect(error()).toBe("The path must be an existing folder.");
    await t.click(t.$$('[data-act="cancel"]')[0]);
    expect(t.$$("dialog")).toHaveLength(0);
    expect(t.shown()).toEqual(["Proj p1"]);
  });

  test("an edit sends only what changed", async () => {
    const t = await setup();
    await t.act("pick");
    await t.item("Edit Proj p1");
    await t.type(t.$$<HTMLInputElement>("#ex-pf-name")[0]!, "Renamed");
    t.$$("dialog form")[0]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(t.sent("projects.update")).toEqual([{ id: "p1", name: "Renamed" }]);
    expect(t.shown()).toEqual(["Renamed"]);
    expect(t.detached).toEqual([]);
  });

  test("a removal asks, then shows the neighbour", async () => {
    const t = await setup({ ui: { trees: ["p2"] } });
    await t.act("pick");
    await t.item("Remove Proj p2");
    expect(t.asked[0]).toMatchObject({ title: "Remove Proj p2?", danger: true });
    expect(t.sent("projects.delete")).toEqual([{ id: "p2" }]);
    expect(t.shown()).toEqual(["Proj p3"]);
    expect(t.state.ui.state.get().trees).toEqual(["p3"]);
    expect(t.detached).toEqual(["p2"]);
    expect(t.notices).toEqual(["Removed project Proj p2"]);
  });

  test("a removal cancelled at the unsaved files changes nothing", async () => {
    const t = await setup({ ui: { trees: ["p2"] }, closeOk: false });
    await t.act("pick");
    await t.item("Remove Proj p2");
    expect(t.sent("projects.delete")).toEqual([]);
    expect(t.shown()).toEqual(["Proj p2"]);
    expect(t.notices).toEqual([]);
  });

  test("Alt with an arrow reorders the list", async () => {
    const t = await setup();
    await t.act("pick");
    const first = t.$$(".nc-sort-item")[0]!;
    await t.key(first, "ArrowDown", { altKey: true });
    expect(t.sent("projects.order")).toEqual([{ ids: ["p2", "p1", "p3"] }]);
    expect(t.state.projects.list.get().map((p) => p.id)).toEqual(["p2", "p1", "p3"]);
  });

  test("a failed order goes to the error bar", async () => {
    const t = await setup({ fail: { "projects.order": "Server gone." } });
    await t.act("pick");
    await t.key(t.$$(".nc-sort-item")[0]!, "End", { altKey: true });
    expect(t.errors).toEqual(["Server gone."]);
  });
});

describe("sidebar trees", () => {
  test("opens, swaps and closes the second tree", async () => {
    const t = await setup();
    await t.act("more");
    await t.item("Open second tree");
    expect(t.shown()).toEqual(["Proj p1", "Proj p2"]);
    expect(t.paths(1)).toContain("a.ts");

    await t.act("pick");
    await t.item("Proj p2");
    expect(t.shown()).toEqual(["Proj p2", "Proj p1"]);

    await t.act("more", 1);
    await t.item("Close this tree");
    expect(t.shown()).toEqual(["Proj p2"]);
    expect(t.state.ui.state.get().trees).toEqual(["p2"]);
  });

  test("stores the sizes the user drags", async () => {
    const t = await setup({ ui: { trees: ["p1", "p2"] } });
    const [frame, trees] = t.$$("nc-split");
    trees!.dispatchEvent(new CustomEvent("nc-split-change", { detail: { sizes: [0.4, 0.6], final: false } }));
    expect(t.state.ui.state.get().treeSizes).toEqual([0.5, 0.5]);
    trees!.dispatchEvent(new CustomEvent("nc-split-change", { detail: { sizes: [0.3, 0.7], final: true } }));
    frame!.dispatchEvent(new CustomEvent("nc-split-change", { detail: { sizes: [0.2, 0.8], final: true } }));
    expect(t.state.ui.state.get()).toMatchObject({ treeSizes: [0.3, 0.7], sizes: [0.2, 0.8] });
  });

  test("header buttons act on their own project", async () => {
    const t = await setup({ ui: { trees: ["p1", "p2"] } });
    await t.act("newfile", 1);
    await t.act("more", 0);
    await t.item("New folder");
    expect(t.calls).toEqual([
      ["create", { project: "p2", kind: "file" }],
      ["create", { project: "p1", kind: "dir" }],
    ]);
  });

  test("reveals a file and changes the project for it, except when automatic", async () => {
    const t = await setup({ ui: { collapsed: true } });
    expect(t.heads()).toHaveLength(0);
    await sidebar!.reveal({ project: "p2", path: "src/main.ts" }, { auto: true });
    expect(t.state.ui.state.get()).toMatchObject({ collapsed: true, trees: [] });
    await sidebar!.reveal({ project: "p2", path: "src/main.ts" });
    await settle();
    expect(t.shown()).toEqual(["Proj p2"]);
    expect(t.paths()).toContain("src/main.ts");
    expect(sidebar!.focused()!.tree!.selection().map((n) => n.path)).toEqual(["src/main.ts"]);
  });

  test("a panel covers the focused tree", async () => {
    const t = await setup();
    const panel = document.createElement("div");
    sidebar!.cover(panel);
    expect(t.heads()[0]!.hasAttribute("data-covered")).toBe(true);
    expect(panel.parentElement).toBe(t.heads()[0]!);
    sidebar!.cover();
    expect(panel.isConnected).toBe(false);
    expect(t.heads()[0]!.hasAttribute("data-covered")).toBe(false);
  });
});

describe("sidebar find", () => {
  test("filters the tree and steps from the first match", async () => {
    const t = await setup();
    sidebar!.openFind();
    expect(document.activeElement).toBe(t.find());
    await t.type(t.find(), ".ts");
    expect(t.status()).toBe("1/2");
    expect(t.paths()).toEqual(["", "src", "src/main.ts", "a.ts"]);

    const selected = () => sidebar!.focused()!.tree!.selection().map((n) => n.path);
    await t.key(t.find(), "Enter");
    expect([t.status(), selected()]).toEqual(["1/2", ["src/main.ts"]]);
    await t.key(t.find(), "ArrowDown");
    expect([t.status(), selected()]).toEqual(["2/2", ["a.ts"]]);
    await t.key(t.find(), "ArrowDown");
    expect(t.status()).toBe("1/2");
  });

  test("without the filter every row stays", async () => {
    const t = await setup();
    sidebar!.openFind();
    await t.type(t.find(), "a.ts");
    expect(t.paths()).toEqual(["", "a.ts"]);
    await t.act("filter");
    expect(t.paths()).toEqual(["", "src", "a.ts", "b.txt"]);
  });

  test("says when nothing matches or the index is not there yet", async () => {
    const t = await setup();
    sidebar!.openFind();
    await t.type(t.find(), "nothing");
    expect(t.status()).toBe("No match");
    t.names.set({ entries: [], at: 0, loading: true });
    await settle();
    expect(t.status()).toBe("Loading…");
    t.names.set({ entries: [], at: 0, loading: false, error: "Access denied." });
    await settle();
    expect(t.status()).toBe("Access denied.");
  });

  test("Escape closes the bar and brings the tree back", async () => {
    const t = await setup();
    sidebar!.openFind();
    await t.type(t.find(), "a.ts");
    await t.key(t.find(), "Escape");
    expect(t.heads()[0]!.querySelector<HTMLElement>(".ex-find")!.hidden).toBe(true);
    expect(t.paths()).toEqual(["", "src", "a.ts", "b.txt"]);
  });
});

describe("sidebar frame", () => {
  test("follows the side setting and keeps the widths", async () => {
    const t = await setup({ ui: { sizes: [0.3, 0.7] } });
    expect(t.panes()[0]!.querySelector(".ex-side")).not.toBeNull();
    expect(t.panes()[1]!.contains(t.work)).toBe(true);
    t.settings.set({ "explorer.sidebarSide": "right" });
    await settle();
    expect(t.$$(".ex-side")).toHaveLength(1);
    expect(t.panes()[0]!.contains(t.work)).toBe(true);
    expect(t.panes()[1]!.querySelector(".ex-side")).not.toBeNull();
    t.host.querySelector(".ex-split")!.dispatchEvent(new CustomEvent("nc-split-change", { detail: { sizes: [0.6, 0.4], final: true } }));
    expect(t.state.ui.state.get().sizes).toEqual([0.4, 0.6]);
  });

  test("collapses, and hides for a maximized pane", async () => {
    const t = await setup();
    const side = () => t.panes()[0]!.hidden;
    expect(side()).toBe(false);
    sidebar!.toggle();
    expect([side(), t.state.ui.state.get().collapsed]).toEqual([true, true]);
    sidebar!.openFind();
    expect(side()).toBe(false);
    t.state.workspace.maximized.set("pane");
    expect(side()).toBe(true);
    t.state.workspace.maximized.set(undefined);
    expect(side()).toBe(false);
  });
});
