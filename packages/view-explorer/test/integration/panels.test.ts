/** Terminal, SQL, curl, rich Markdown and Settings, each through the mounted view with fake services. */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { commands, settingsPages } from "../../../ui/src/core/registry";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import { useDom } from "../../../ui/test/dom";
import type { CurlClient } from "../../src/curl/client";
import { registerTabKind } from "../../src/host/kinds";
import type { ExplorerHost } from "../../src/host/view";
import { registerExplorerSettings, registerTerminalSettings } from "../../src/settings";
import type { SqlClient } from "../../src/sql/client";
import { fakeServer } from "./fake-server";

useDom();

let createExplorer: typeof import("../../src/host/view").createExplorer;
let mountTerminalTab: typeof import("../../src/terminal/tab").mountTerminalTab;
beforeAll(async () => {
  await import("../../../nocturne/src/split-panes.js?w=explorer-panels" as string);
  await import("../../../nocturne/src/data-table.js?w=explorer-panels" as string);
  ({ createExplorer } = await import("../../src/host/view"));
  ({ mountTerminalTab } = await import("../../src/terminal/tab"));
});

let explorer: ExplorerHost | undefined;
const offs: Array<() => void> = [];
afterEach(() => {
  explorer?.destroy();
  explorer = undefined;
  for (const off of offs.splice(0)) off();
  document.body.replaceChildren();
});

const settle = () => new Promise((r) => setTimeout(r, 30));
const run = (id: string) => (commands.get().find((c) => c.id === id) as KeyCommand).run();
const click = async (selector: string) => {
  document.querySelector<HTMLElement>(selector)!.click();
  await settle();
};

const sent: string[] = [];
const sql: SqlClient = {
  connections: async () => [{ id: "c1", name: "dev" }],
  async run(input, onLine) {
    sent.push(input.sql);
    onLine({ $log: "1 row, 1 ms.", kind: "info" });
  },
  cancel: async () => {},
  commit: async () => ({ log: "" }),
  rollback: async () => ({ log: "" }),
  disconnect: async () => ({ log: "" }),
  status: async () => ({ connected: false, pending: false, busy: false, pendingAgeMs: null }),
  explain: async () => ({ plan: [], text: "" }),
};
const curl: CurlClient = {
  environments: async () => [],
  async send({ request }) {
    sent.push(`${request.method} ${request.url}`);
    return { id: "1", status: 200, statusText: "OK", url: request.url, redirected: false, ms: 1, totalMs: 1, size: 2, truncated: false, contentType: "text/plain", headers: [], fileName: "a.txt", text: "ok" };
  },
  save: async () => undefined,
};

async function open(path: string, text: string) {
  const server = fakeServer();
  server.files.set(`p1:${path}`, { text, etag: "s1" });
  explorer = createExplorer(document, { deps: server.deps(), io: server.io, sql: { client: sql }, curl: { client: curl } });
  explorer.attach(document.body);
  await explorer.ready;
  explorer.state.workspace.openFile({ project: "p1", path });
  await settle();
  return explorer.state;
}

describe("Explorer panels", () => {
  test("a terminal tab", async () => {
    const calls: string[] = [];
    offs.push(
      registerTabKind("terminal", (ctx) =>
        mountTerminalTab(ctx, {
          reveal: () => {},
          api: {
            open: async ({ root }) => (calls.push(`open ${root}`), { session: "s1", ticket: "t" }),
            attach: async (session) => ({ session, ticket: "t" }),
            close: async () => {},
            sessions: async () => [],
            resolvePaths: async () => [],
          },
          create: (_el, o) => (void o.open(), { focus() {}, setVisible() {}, setSettings() {}, destroy() {}, clearFind() {}, onFindResults() {}, find: () => true } as never),
        }),
      ),
    );
    const state = await open("a.txt", "one\n");
    state.workspace.open({ kind: "terminal", project: "p1", path: "" });
    await settle();
    expect(document.querySelector(".ex-term")).not.toBeNull();
    expect(calls).toEqual(["open p1"]);
  });

  test("the SQL panel runs the file and takes the view's commands", async () => {
    sent.length = 0;
    await open("a.sql", "select 1 from dual;\n");
    expect(document.querySelector('[data-act="sql.run"]')).not.toBeNull();
    const picker = document.querySelector<HTMLSelectElement>(".ex-toolbar select")!;
    picker.value = "c1";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await click('[data-act="sql.runAll"]');
    expect(sent).toEqual(["select 1 from dual"]);
    run("explorer.sql.problems");
    await settle();
    expect(document.querySelector('[data-act="sql.steps"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  test("the curl panel sends the request", async () => {
    sent.length = 0;
    await open("a.curl", "curl https://api.test/users\n");
    await click('[data-act="curl.run"]');
    expect(sent).toEqual(["GET https://api.test/users"]);
  });

  test("a Markdown tab toggles between rich and source", async () => {
    await open("a.md", "# Title\n");
    expect(document.querySelector(".milkdown")).not.toBeNull();
    run("explorer.markdown.toggleSource");
    await settle();
    expect(document.querySelector(".cm-editor")!.closest("[hidden]")).toBeNull();
  });

  test("the three Settings pages", () => {
    offs.push(registerExplorerSettings({ environments: async () => [] }), registerTerminalSettings());
    expect(settingsPages.get().map((p) => p.title)).toEqual(expect.arrayContaining(["Explorer", "Editor", "Terminal"]));
  });
});
