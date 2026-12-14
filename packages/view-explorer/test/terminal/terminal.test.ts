import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { findPathLinks } from "../../../xterm/src/paths";
import type { CreateTerminalOptions, TerminalHandle } from "../../../xterm/src";
import { RpcError } from "../../../ui/src/core/rpc";
import { useDom } from "../../../ui/test/dom";
import type { TerminalApi } from "../../src/terminal/api";
import { locatePath } from "../../src/terminal/links";
import { watchTerminals } from "../../src/terminal/watch";
import { createExplorerState } from "../../src/state/persist";
import type { ExplorerState } from "../../src/types";
import { fakeServer } from "../integration/fake-server";

useDom();

let mountTerminalTab: typeof import("../../src/terminal/tab").mountTerminalTab;
beforeAll(async () => {
  ({ mountTerminalTab } = await import("../../src/terminal/tab"));
});

let state: ExplorerState | undefined;
afterEach(() => {
  state?.dispose();
  state = undefined;
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

function fakeApi(live: string[] = []) {
  const calls: string[] = [];
  let next = 0;
  let running = false;
  const api: TerminalApi = {
    async open({ root, path }) {
      const session = `s${++next}`;
      live.push(session);
      calls.push(`open ${root}:${path}`);
      return { session, ticket: "t" };
    },
    async attach(session) {
      calls.push(`attach ${session}`);
      if (!live.includes(session)) throw new RpcError(404, "notfound", "terminalSession", "No such terminal session");
      return { session, ticket: "t" };
    },
    close: async (session) => void calls.push(`close ${session}`),
    sessions: async () => live.map((id) => ({ id, shell: "bash", running })),
    resolvePaths: async (_session, paths) => paths.map(() => null),
  };
  return { api, calls, run: () => (running = true) };
}

function fakeCreate() {
  const opened: Promise<unknown>[] = [];
  const options: CreateTerminalOptions[] = [];
  const create = (_el: HTMLElement, o: CreateTerminalOptions): TerminalHandle => {
    options.push(o);
    opened.push(o.open());
    return { focus() {}, setVisible() {}, setSettings() {}, destroy() {}, clearFind() {}, onFindResults() {}, find: () => true } as unknown as TerminalHandle;
  };
  return { create, options, opened };
}

async function boot() {
  const server = fakeServer();
  state = createExplorerState(server.deps(), server.io);
  await state.ready;
  return { server, state };
}

function mount(state: ExplorerState, id: string, api: TerminalApi, create: ReturnType<typeof fakeCreate>["create"]) {
  const host = document.createElement("div");
  document.body.append(host);
  const tab = state.workspace.layout.get().panes.flatMap((p) => p.tabs).find((t) => t.id === id)!;
  return { host, view: mountTerminalTab({ state, tab, host }, { reveal: () => {}, api, create }) };
}

const routeOf = (state: ExplorerState, id: string) => state.workspace.layout.get().panes.flatMap((p) => p.tabs).find((t) => t.id === id)?.route;

describe("terminal tab", () => {
  test("opens a session in the folder, keeps its id in the route and attaches to it again", async () => {
    const { state } = await boot();
    const { api, calls } = fakeApi();
    const xterm = fakeCreate();
    const id = state.workspace.open({ kind: "terminal", project: "p1", path: "src" });
    const first = mount(state, id, api, xterm.create);
    await settle();
    expect(routeOf(state, id)).toEqual({ kind: "terminal", project: "p1", path: "src", session: "s1" });
    first.view.destroy();
    mount(state, id, api, xterm.create);
    await settle();
    expect(calls).toEqual(["open p1:src", "attach s1"]);
    expect(xterm.options.at(-1)!.shell).toBe("bash");
  });

  test("a session the server no longer knows opens a new shell", async () => {
    const { state } = await boot();
    const { api, calls } = fakeApi();
    const id = state.workspace.open({ kind: "terminal", project: "p1", path: "", session: "gone" });
    mount(state, id, api, fakeCreate().create);
    await settle();
    expect(calls).toEqual(["attach gone", "open p1:"]);
    expect(routeOf(state, id)).toMatchObject({ session: "s1" });
  });

  test("a second tab of the same session opens its own shell", async () => {
    const { state } = await boot();
    const { api, calls } = fakeApi(["a"]);
    const one = state.workspace.open({ kind: "terminal", project: "p1", path: "", session: "a" });
    mount(state, one, api, fakeCreate().create);
    const two = state.workspace.open({ kind: "terminal", project: "p1", path: "", session: "a" });
    mount(state, two, api, fakeCreate().create);
    await settle();
    expect(calls).toEqual(["attach a", "open p1:"]);
  });

  test("the terminal limit shows and does not retry", async () => {
    const { state } = await boot();
    const { api } = fakeApi();
    api.open = async () => {
      throw new RpcError(400, "invalid", "terminalLimit", "Too many terminal sessions");
    };
    const xterm = fakeCreate();
    const id = state.workspace.open({ kind: "terminal", project: "p1", path: "" });
    const { host } = mount(state, id, api, xterm.create);
    await settle();
    expect(host.textContent).toContain("Terminal limit reached");
    expect(await Promise.race([xterm.opened[0]!.then(() => "done"), settle().then(() => "waiting")])).toBe("waiting");
  });

  test("closing a running terminal asks, then closes its session", async () => {
    const { server, state } = await boot();
    const { api, calls, run } = fakeApi(["a"]);
    run();
    const off = watchTerminals(state, api);
    const id = state.workspace.open({ kind: "terminal", project: "p1", path: "", session: "a" });
    server.answer({ ok: false });
    expect(await state.workspace.close(id)).toBe(false);
    expect(calls).toEqual([]);
    server.answer({ ok: true });
    expect(await state.workspace.close(id)).toBe(true);
    expect(server.asked).toEqual(["Close terminal?", "Close terminal?"]);
    expect(calls).toEqual(["close a"]);
    off();
  });
});

describe("terminal paths", () => {
  test("finds paths with their lines", () => {
    expect(findPathLinks("at C:\\p\\src\\a.ts:12:3 and ./b/c.ts(4,5) see x.ts:7.").map((l) => [l.text, l.line])).toEqual([
      ["C:\\p\\src\\a.ts", 12],
      ["./b/c.ts", 4],
      ["x.ts", 7],
    ]);
    expect(findPathLinks("https://example.com/a/b and plain words.")).toEqual([]);
  });

  test("places an absolute path in the deepest project", () => {
    const projects = [
      { id: "a", path: "C:\\p", name: "a", position: 0 },
      { id: "b", path: "C:/p/sub", name: "b", position: 1 },
    ];
    expect(locatePath("c:\\P\\sub\\x.ts", projects)).toEqual({ ref: { project: "b", path: "x.ts" }, folder: false });
    expect(locatePath("C:\\p\\dir/", projects)).toEqual({ ref: { project: "a", path: "dir" }, folder: true });
    expect(locatePath("D:\\other", projects)).toBeUndefined();
  });
});
