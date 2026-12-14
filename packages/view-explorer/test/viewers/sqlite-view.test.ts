import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { openDb } from "../../../platform/src/sqlite";
import { sqlite } from "../../../files/src/read";
import { fixture, type Fixture } from "../../../files/test/helpers";
import { useDom } from "../../../ui/test/dom";
import { join } from "node:path";

useDom();

let mountSqlite: typeof import("../../src/viewers/sqlite-view").mountSqlite;
let f: Fixture;
beforeAll(async () => {
  ({ mountSqlite } = await import("../../src/viewers/sqlite-view"));
  f = fixture();
  const db = openDb(join(f.dir, "a.db"));
  db.exec("CREATE TABLE t (id INTEGER, note TEXT, data BLOB); CREATE VIEW v AS SELECT id FROM t WHERE id < 2;");
  for (let i = 0; i < 250; i++) db.run("INSERT INTO t VALUES (?, ?, ?)", [i, null, new Uint8Array(3)]);
  db.close();
});
afterAll(() => f.cleanup());
afterEach(() => document.body.replaceChildren());

const settle = () => new Promise((r) => setTimeout(r, 50));

async function setup() {
  const load = (table?: string, offset?: number) => sqlite(f.fs, f.root, "a.db", { table, offset });
  const host = document.createElement("div");
  document.body.append(host);
  mountSqlite(host, await load(), load);
  const click = async (selector: string) => {
    host.querySelector<HTMLElement>(selector)!.click();
    await settle();
  };
  const summary = () => host.querySelector(".ex-table-sum")!.textContent;
  return { host, click, summary };
}

describe("sqlite viewer", () => {
  test("lists tables and views and shows the first page", async () => {
    const { host, summary } = await setup();
    expect([...host.querySelectorAll("button[data-table]")].map((b) => b.textContent)).toEqual(["t table", "v view"]);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(200);
    expect([...host.querySelectorAll("tbody tr:first-child td")].map((td) => td.textContent)).toEqual(["0", "NULL", "<blob 3 bytes>"]);
    expect(summary()).toBe("rows 1–200 of 250 · read-only");
  });

  test("pages rows and picks another table", async () => {
    const { host, click, summary } = await setup();
    await click('button[data-page="1"]');
    expect(summary()).toBe("rows 201–250 of 250 · read-only");
    expect(host.querySelector('button[data-page="1"]')!.getAttribute("aria-disabled")).toBe("true");
    await click('button[data-table="1"]');
    expect(summary()).toBe("rows 1–2 of 2 · read-only");
    expect(host.querySelector('button[data-table="1"]')!.getAttribute("aria-current")).toBe("true");
  });
});
