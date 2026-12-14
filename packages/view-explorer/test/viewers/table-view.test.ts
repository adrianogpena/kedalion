import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { parseTable, ROW_LIMIT, type TableData } from "../../src/model/table";

useDom();

let mountTable: typeof import("../../src/viewers/table-view").mountTable;
beforeAll(async () => {
  ({ mountTable } = await import("../../src/viewers/table-view"));
});

afterEach(() => document.body.replaceChildren());

const FIXTURE = "name,qty,day\nbeta,10,2026-01-02\nalpha,9,2026-01-01\ngamma,,2026-01-03\n";

function setup(text = FIXTURE) {
  const host = document.createElement("div");
  document.body.append(host);
  mountTable(host, parseTable("a.csv", text) as TableData);
  const column = (i: number) => [...host.querySelectorAll("tbody tr")].map((tr) => tr.children[i]!.textContent);
  const sort = (i: number) => host.querySelector<HTMLElement>(`button[data-col="${i}"]`)!.click();
  return { host, column, sort };
}

describe("table viewer", () => {
  test("shows the type of each column and aligns numbers", () => {
    const { host } = setup();
    expect([...host.querySelectorAll("th small")].map((s) => s.textContent)).toEqual(["text", "number", "date"]);
    expect([...host.querySelectorAll("th")].map((th) => th.hasAttribute("data-num"))).toEqual([false, true, false]);
  });

  test("a header click sorts ascending, descending, none", () => {
    const { host, column, sort } = setup();
    const state = () => host.querySelectorAll("th")[0]!.getAttribute("aria-sort");
    sort(0);
    expect([state(), column(0)]).toEqual(["ascending", ["alpha", "beta", "gamma"]]);
    sort(0);
    expect([state(), column(0)]).toEqual(["descending", ["gamma", "beta", "alpha"]]);
    sort(0);
    expect([state(), column(0)]).toEqual(["none", ["beta", "alpha", "gamma"]]);
  });

  test("the filter keeps rows with a matching cell", async () => {
    const { host, column } = setup();
    const input = host.querySelector("input")!;
    input.value = "ALPH";
    input.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 200));
    expect(column(0)).toEqual(["alpha"]);
    expect(host.querySelector(".ex-table-sum")!.textContent).toBe("1 / 3 rows · 3 columns");
  });

  test("draws at most the row limit and says so", () => {
    const { host, column } = setup(`n\n${Array.from({ length: ROW_LIMIT + 1 }, (_, i) => i).join("\n")}`);
    expect(column(0)).toHaveLength(ROW_LIMIT);
    expect(host.querySelector(".ex-banners")!.textContent).toContain(`first ${ROW_LIMIT}`);
  });
});
