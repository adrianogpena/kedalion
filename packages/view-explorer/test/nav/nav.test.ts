import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { signal } from "../../../ui/src/core/signal";
import { useDom } from "../../../ui/test/dom";
import { singlePane, newTab } from "../../src/model/layout";
import { createWorkspace } from "../../src/state/workspace";
import type { ExplorerState, Route } from "../../src/types";

useDom();

let nav: typeof import("../../src/nav");
beforeAll(async () => {
  nav = await import("../../src/nav");
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.body.replaceChildren();
});

const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const settle = () => new Promise((r) => setTimeout(r, 0));
const row = (tabId: string, extra: Record<string, unknown> = { project: "p", path: `${tabId}.ts` }) => ({ tabId, draft: "abc", savedAt: 0, ...extra });

function setup(o: { rows?: ReturnType<typeof row>[]; settings?: Record<string, unknown>; ok?: boolean } = {}) {
  const calls: unknown[] = [];
  const restored: string[] = [];
  const discarded: string[] = [];
  const revealed: unknown[] = [];
  const recovered = signal(o.rows ?? []);
  const buffers = {
    of: () => undefined,
    holders: () => [],
    release: () => {},
    onSavedAs: () => () => {},
    recovered,
    restore(entry: { tabId: string }) {
      restored.push(entry.tabId);
      recovered.set(recovered.get().filter((r) => r.tabId !== entry.tabId));
    },
    async discardRecovered(id: string) {
      discarded.push(id);
      recovered.set(recovered.get().filter((r) => r.tabId !== id));
    },
  };
  const deps = {
    setting: (key: string) => o.settings?.[key],
    ask: { confirm: async () => ({ ok: o.ok !== false }) },
    notify: { errorBar: () => {} },
    call: async (name: string, input: unknown) => {
      calls.push([name, input]);
      return { entries: [{ name: "lib", kind: "dir" }, { name: "b.ts", kind: "file" }] };
    },
  };
  const list = signal([{ id: "p", name: "Proj", path: "C:/p", position: 0 }]);
  const projects = { list, get: (id: string) => list.get().find((p) => p.id === id) };
  const workspace = createWorkspace(deps as never, { buffers: buffers as never, projects: projects as never }, singlePane(newTab<Route>({ kind: "welcome" })));
  const state = { deps, buffers, projects, workspace, ui: { state: signal({ showExcluded: {} }) } } as unknown as ExplorerState;
  const host = document.createElement("div");
  document.body.append(host);
  const tabs = () => workspace.layout.get().panes[0]!.tabs;
  const reveal = (ref: unknown) => void revealed.push(ref);
  return { state, workspace, host, tabs, reveal, calls, restored, discarded, revealed };
}

const item = (text: string) => $$('[role="menuitem"]').find((el) => el.textContent?.startsWith(text))!;

describe("path bar", () => {
  function mount(s: ReturnType<typeof setup>, route: Route) {
    const header = nav.createPathBar(s.state, { reveal: s.reveal })(s.host);
    cleanups.push(header.destroy);
    header.show(newTab(route));
    return header;
  }
  const file: Route = { kind: "file", project: "p", path: "src/ui/a.ts" };
  const seg = (i: number) => $$(".nc-crumb-seg")[i]!;

  test("shows the root and the segments of a file, nothing for other tabs or with the setting off", () => {
    const s = setup();
    const header = mount(s, file);
    expect($$(".nc-crumb-seg").map((e) => e.textContent)).toEqual(["Proj", "src", "ui", "a.ts"]);
    header.show(newTab<Route>({ kind: "welcome" }));
    expect($$(".ex-crumbs")[0]!.hidden).toBe(true);
    mount(setup({ settings: { "explorer.breadcrumbs": false } }), file);
    expect($$(".ex-crumbs").every((e) => e.hidden)).toBe(true);
  });

  test("a folder segment lists itself, the file segment its folder", async () => {
    const s = setup();
    mount(s, file);
    seg(1).click();
    await settle();
    seg(3).click();
    await settle();
    seg(0).click();
    await settle();
    expect(s.calls.map((c) => (c as [string, { path: string }])[1].path)).toEqual(["src", "src/ui", ""]);
  });

  test("picking a file opens it, picking a folder reveals it", async () => {
    const s = setup();
    mount(s, file);
    seg(1).click();
    await settle();
    item("lib/").click();
    expect(s.revealed).toEqual([{ project: "p", path: "src/lib" }]);
    seg(1).click();
    await settle();
    item("b.ts").click();
    expect(s.workspace.activeRoute()).toEqual({ kind: "file", project: "p", path: "src/b.ts" });
  });
});

describe("welcome", () => {
  function mount(s: ReturnType<typeof setup>, o: { added?: () => void } = {}) {
    const recent = nav.createRecent(s.workspace);
    const view = nav.mountWelcome(s.state, s.host, s.tabs()[0]!.id, { recent, reveal: s.reveal, addProject: o.added ?? (() => {}) });
    cleanups.push(view.destroy, recent.dispose);
    return { recent, view };
  }
  const act = (name: string) => $$(`[data-act="${name}"]`);

  test("lists the projects and reveals or adds one", () => {
    const s = setup();
    let added = 0;
    mount(s, { added: () => added++ });
    expect($$('[data-id="recovered"]')).toHaveLength(0);
    act("project")[0]!.click();
    act("add")[0]!.click();
    expect(s.revealed).toEqual([{ project: "p", path: "" }]);
    expect(added).toBe(1);
  });

  test("lists recent files, newest first", () => {
    const s = setup();
    mount(s);
    s.workspace.openFile({ project: "p", path: "a.ts" });
    s.workspace.openFile({ project: "p", path: "b.ts" });
    expect(act("recent").map((e) => e.querySelector("b")!.textContent)).toEqual(["b.ts", "a.ts"]);
  });

  test("opening a recovered draft keeps Welcome until the last one", () => {
    const s = setup({ rows: [row("one"), row("two", { untitled: { lang: "sql" } })] });
    mount(s);
    act("open")[0]!.click();
    expect(s.restored).toEqual(["one"]);
    expect(s.tabs().map((t) => t.route.kind)).toEqual(["welcome", "file"]);
    act("open")[0]!.click();
    expect(s.tabs().map((t) => t.route.kind)).toEqual(["file", "untitled"]);
  });

  test("discard asks first", async () => {
    const no = setup({ rows: [row("one")], ok: false });
    mount(no);
    act("discard")[0]!.click();
    await settle();
    expect(no.discarded).toEqual([]);
    document.body.replaceChildren();

    const yes = setup({ rows: [row("one")] });
    mount(yes);
    act("discard")[0]!.click();
    await settle();
    expect(yes.discarded).toEqual(["one"]);
    expect($$('[data-id="recovered"]')).toHaveLength(0);
  });
});
