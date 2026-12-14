import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import type { ViewerContext } from "../../src/viewers/frame";

useDom();

let json: typeof import("../../src/viewers/json-view");
beforeAll(async () => {
  json = await import("../../src/viewers/json-view");
});

afterEach(() => document.body.replaceChildren());

async function setup(text: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const state = { buffers: { of: () => undefined }, deps: { notify: { notice: () => {} } } };
  await json.jsonViewer({ host, text, tabId: "t", state } as unknown as ViewerContext);
  const rows = () => [...host.querySelectorAll<HTMLElement>(".ex-json-row")];
  const search = (value: string) => {
    const input = host.querySelector("input")!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  return { host, rows, search };
}

describe("json viewer", () => {
  test("builds paths", () => {
    expect(json.pathOf(["a", 2, "b c"])).toBe('$.a[2]["b c"]');
  });

  test("draws children only when a node opens, in pages", async () => {
    const { host, rows } = await setup(JSON.stringify({ list: Array.from({ length: json.PAGE + 1 }, (_, i) => i) }));
    expect(rows()).toHaveLength(2);
    host.querySelectorAll("summary")[1]!.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
    expect(rows()).toHaveLength(2 + json.PAGE);
    host.querySelector<HTMLElement>("button[data-act=rest]")!.click();
    expect(rows()).toHaveLength(3 + json.PAGE);
    host.querySelectorAll("summary")[1]!.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
    expect(host.querySelectorAll("details")[1]!.open).toBe(false);
  });

  test("search opens the way to a match", async () => {
    const { host, search } = await setup('{"a":{"b":{"needle":1}}}');
    search("needle");
    expect(host.querySelector("[data-current]")!.textContent).toContain("needle");
    expect(host.querySelector(".ex-table-sum")!.textContent).toBe("1/1");
  });

  test("comment lines are accepted, bad JSON shows the message above the source", async () => {
    expect((await setup('// note\n{"a":1}')).rows()).toHaveLength(2);
    document.body.replaceChildren();
    const { host } = await setup("{nope");
    expect(host.querySelector(".ex-banners")!.textContent!.length).toBeGreaterThan(0);
    expect(host.querySelector("pre")!.textContent).toBe("{nope");
  });
});
