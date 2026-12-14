import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { config } from "../../../ui/src/core/config";
import { commands } from "../../../ui/src/core/registry";
import { effectiveBindings, type KeyCommand } from "../../../ui/src/keys/bindings";
import { useDom } from "../../../ui/test/dom";
import { registerExplorerAsks } from "../../src/host/asks";
import { openInbound, parseInbound } from "../../src/host/inbound";
import { registerRichEditor, registerTabKind } from "../../src/host/kinds";
import type { ExplorerHost } from "../../src/host/view";
import type { ExplorerState, FileRef } from "../../src/types";
import { fakeServer } from "../integration/fake-server";

useDom();

let createExplorer: typeof import("../../src/host/view").createExplorer;
beforeAll(async () => {
  config.set({});
  await import("../../../nocturne/src/split-panes.js?w=explorer-host" as string);
  ({ createExplorer } = await import("../../src/host/view"));
});

let explorer: ExplorerHost | undefined;
afterEach(() => {
  explorer?.destroy();
  explorer = undefined;
  document.body.replaceChildren();
});

async function mount(settings: Record<string, unknown> = {}) {
  const server = fakeServer();
  explorer = createExplorer(document, { deps: server.deps(settings), io: server.io });
  explorer.attach(document.body);
  await explorer.ready;
  return { server, explorer };
}

const ids = () => commands.get().map((c) => c.id);
const command = (id: string) => commands.get().find((c) => c.id === id) as KeyCommand;

describe("commands", () => {
  test("are registered while the view is attached, with their default keys", async () => {
    const { explorer } = await mount();
    expect(ids()).toEqual(expect.arrayContaining(["explorer.tab.new", "explorer.tab.select9", "explorer.pane.maximize", "explorer.focusBreadcrumbs", "palette.quickOpen", "explorer.sql.merge", "explorer.markdown.zoomFit"]));
    expect(command("explorer.breadcrumbs").keys).toEqual(["Ctrl+Shift+.", "Ctrl+Shift+>"]);
    expect(command("explorer.toggleSidebar").inInput).toBe(false);
    expect(effectiveBindings().get().find((b) => b.id === "explorer.tab.saveAll")?.bindings).toEqual([["Ctrl+K", "S"]]);
    explorer.detach();
    expect(ids().filter((id) => id.startsWith("explorer.") || id === "palette.quickOpen")).toEqual([]);
    explorer.attach(document.body);
    expect(ids()).toContain("explorer.tab.new");
  });

  test("of a file type apply only to its tabs", async () => {
    const { explorer } = await mount();
    expect(command("explorer.markdown.italic").when!()).toBe(false);
    explorer.state.workspace.openFile({ project: "p1", path: "a.md" });
    expect(command("explorer.markdown.toggleSource").when!()).toBe(true);
    expect(command("explorer.markdown.italic").when!()).toBe(false);
    const off = registerRichEditor(() => ({ headings: () => [], destroy: () => {} }));
    expect(command("explorer.markdown.italic").when!()).toBe(true);
    off();
    expect(command("explorer.sql.format").when!()).toBe(false);
  });

  test("new tab and close act on the panes", async () => {
    const { explorer } = await mount();
    const count = () => explorer.state.workspace.layout.get().panes[0]!.tabs.length;
    const before = count();
    command("explorer.tab.new").run();
    expect(count()).toBe(before + 1);
    command("explorer.tab.close").run();
    await new Promise((r) => setTimeout(r, 0));
    expect(count()).toBe(before);
  });
});

describe("tab kinds", () => {
  test("a registered kind fills the tabs of its route", async () => {
    const log: string[] = [];
    const off = registerTabKind("terminal", ({ tab, host }) => {
      host.textContent = "fake terminal";
      log.push(`open ${tab.route.kind}`);
      return { destroy: () => void log.push("close") };
    });
    const { explorer } = await mount();
    const id = explorer.state.workspace.open({ kind: "terminal", project: "p1", path: "" });
    expect(document.body.textContent).toContain("fake terminal");
    await explorer.state.workspace.close(id);
    expect(log).toEqual(["open terminal", "close"]);
    off();
  });
});

describe("page asks", () => {
  function ask(state: () => ExplorerState | undefined) {
    const asks = new Map<string, (body: Record<string, unknown>) => Promise<unknown>>();
    registerExplorerAsks(state, ((topic: string, fn: (body: Record<string, unknown>) => Promise<unknown>) => {
      asks.set(topic, fn);
      return () => {};
    }) as never);
    return (topic: string, body: Record<string, unknown> = {}) => asks.get(topic)!(body);
  }

  test("without a view nothing is unsaved", async () => {
    const send = ask(() => undefined);
    expect(await send("ui.dirty")).toEqual({ unsaved: 0, untitled: 0 });
    expect(await send("ui.save")).toEqual({ ok: true });
    expect(await send("ui.flush")).toEqual({ ok: true });
  });

  test("answer from the state", async () => {
    const flushed: unknown[] = [];
    const state = {
      ready: Promise.resolve(),
      buffers: { counts: () => ({ unsaved: 1, untitled: 2 }) },
      workspace: { saveAll: async () => false },
      flush: async (opts: unknown) => void flushed.push(opts),
    } as unknown as ExplorerState;
    const send = ask(() => state);
    expect(await send("ui.dirty")).toEqual({ unsaved: 1, untitled: 2 });
    expect(await send("ui.save")).toEqual({ ok: false });
    expect(await send("ui.flush", { discard: true })).toEqual({ ok: true });
    expect(flushed).toEqual([{ discard: true }]);
  });
});

describe("inbound", () => {
  const parse = (query: string) => parseInbound(new URLSearchParams(query));

  test("reads path, project and line", () => {
    expect(parse("path=C%3A%2Fp%2Fa.ts%3A14")).toEqual({ path: "C:/p/a.ts", line: 14 });
    expect(parse("project=p1&open=src&line=3")).toEqual({ project: "p1", path: "src", line: 3 });
    expect(parse("")).toBeUndefined();
  });

  function fake(kind: "file" | "dir" = "file") {
    const log: unknown[] = [];
    const state = {
      ready: Promise.resolve(),
      projects: { get: (id: string) => (id === "p1" ? { id } : undefined), locate: (p: string) => (p.startsWith("C:/p/") ? { project: "p1", path: p.slice(5) } : undefined) },
      deps: { notify: { notice: (text: string) => log.push(text) }, call: async () => ({ kind }) },
      workspace: { openFile: (ref: FileRef, opts: unknown) => log.push(["open", ref.path, opts]) },
    } as unknown as ExplorerState;
    const reveal = async (ref: FileRef, opts: unknown) => void log.push(["reveal", ref.path, opts]);
    return { log, open: (query: string) => openInbound(state, parse(query)!, reveal) };
  }

  test("a file opens at its line and is revealed", async () => {
    const s = fake();
    await s.open("path=C%3A%2Fp%2Fa.ts%3A2");
    expect(s.log).toEqual([["open", "a.ts", { line: 2 }], ["reveal", "a.ts", {}]]);
  });

  test("a folder is only revealed, expanded", async () => {
    const s = fake("dir");
    await s.open("project=p1&path=src");
    expect(s.log).toEqual([["reveal", "src", { open: true }]]);
  });

  test("a relative path or one outside every project is refused", async () => {
    const s = fake();
    await s.open("path=a.ts");
    await s.open("path=D%3A%2Fx");
    expect(s.log).toEqual(["A kedalion://explorer path must be absolute.", "This path is outside every project."]);
  });
});
