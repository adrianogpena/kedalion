import { afterEach, expect, test } from "bun:test";
import { mountLogs, type LogCalls, type LogRow } from "../../src/settings-pages/logs";
import { mountMcpStatus } from "../../src/settings-pages/mcp-status";
import { useDom } from "../dom";

useDom();

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const row: LogRow = { id: 1, at: 0, write: true, ms: 9, error: null, connectionId: "gone", sql: "update t\nset a = 1", rows: 1, session: "Fix test" };

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
});

async function mount(list: LogRow[], confirm = true) {
  const calls: unknown[][] = [];
  const fake: LogCalls = {
    list: async () => list,
    filter: async (...a) => {
      calls.push(["filter", ...a]);
      return [];
    },
    remove: async (...a) => void calls.push(["remove", ...a]),
    clear: async (...a) => void calls.push(["clear", ...a]),
    connections: async () => [],
  };
  const host = document.createElement("div");
  document.body.append(host);
  stop = mountLogs(host, { calls: fake, notify: { notice: () => {}, errorBar: () => {} }, ask: { confirm: async () => ({ ok: confirm }) } });
  await flush();
  return { host, calls, $: <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T };
}

test("rows show the deleted connection, write chip, session and expand", async () => {
  const { host, $ } = await mount([row]);
  expect(host.textContent).toContain("(deleted)");
  expect(host.textContent).toContain("write");
  expect(host.textContent).toContain("Fix test");
  expect(host.querySelector("pre")).toBeNull();
  $('[data-act="lg-toggle"]').click();
  expect($("pre").textContent).toBe("update t\nset a = 1");
});

test("the filter box asks the server", async () => {
  const { host, calls, $ } = await mount([row]);
  const box = $<HTMLInputElement>('[data-lg="lg-text"]');
  box.value = "zzz";
  box.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  expect(calls).toEqual([["filter", "sql", "ui", { text: "zzz" }]]);
  expect(host.textContent).toContain("No matching entries.");
});

test("Clear asks and removes the shown log only", async () => {
  const no = await mount([row], false);
  no.$('[data-act="lg-clear"]').click();
  await flush();
  expect(no.calls).toEqual([]);
  stop?.();
  const yes = await mount([row]);
  yes.$('[data-act="lg-clear"]').click();
  await flush();
  expect(yes.calls).toEqual([["clear", "sql", "ui"]]);
});

test("an empty log", async () => {
  const { host, $ } = await mount([]);
  expect(host.textContent).toContain("No entries.");
  expect($<HTMLButtonElement>('[data-act="lg-clear"]').disabled).toBe(true);
});

test("MCP lists tools by name with counts and marks the browser server off", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  stop = mountMcpStatus(host, {
    status: async () => [
      { key: "kedalion-data", url: "http://x/mcp/data", tools: [{ name: "b", calls: 2 }, { name: "a", calls: 0 }] },
      { key: "kedalion-browser", url: "http://x/mcp/browser", tools: [{ name: "c", calls: 1 }] },
    ],
    notify: { errorBar: () => {} },
    setting: () => false,
  });
  await flush();
  expect([...host.querySelectorAll("dt")].map((e) => e.textContent)).toEqual(["a", "b"]);
  expect(host.querySelector('[data-server="kedalion-browser"]')!.textContent).toContain("Off");
});
