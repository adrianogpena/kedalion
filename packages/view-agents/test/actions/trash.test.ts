import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { mountTrash } from "../../src/actions/trash";
import { harness } from "./fixtures";

useDom();

const entries = [
  { id: "old", account: "default", title: "Old one", originalPath: "C:/x/old.jsonl", trashedAt: 1000 },
  { id: "new", account: "default", title: "New one", originalPath: "C:/x/new.jsonl", trashedAt: 5000 },
];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("mountTrash", () => {
  test("lists newest first with the path as tooltip", async () => {
    const h = harness([], { "trash.list": () => ({ entries }) });
    const el = document.createElement("div");
    const stop = mountTrash(el, h.ctx);
    await flush();
    const rows = [...el.querySelectorAll<HTMLElement>(".ag-trash-row")];
    expect(rows.map((r) => r.querySelector(".ag-trash-name")?.textContent)).toEqual(["New one", "Old one"]);
    expect(rows[0]?.title).toBe("C:/x/new.jsonl");
    stop();
    expect(el.children.length).toBe(0);
  });

  test("empty list shows the text and disables Empty trash", async () => {
    const h = harness([], { "trash.list": () => ({ entries: [] }) });
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    expect(el.querySelector(".ag-trash-none")?.textContent).toBe("The trash is empty.");
    expect(el.querySelector<HTMLButtonElement>(".ag-trash-empty")?.disabled).toBe(true);
  });

  test("load error shows Retry", async () => {
    let fail = true;
    const h = harness([], {
      "trash.list": () => {
        if (fail) throw new Error("nope");
        return { entries };
      },
    });
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    expect(el.querySelector(".ag-trash-error")?.textContent).toContain("nope");
    fail = false;
    el.querySelector<HTMLButtonElement>(".ag-trash-error button")!.click();
    await flush();
    expect(el.querySelectorAll(".ag-trash-row").length).toBe(2);
  });

  test("restore selects the session and shows the notice", async () => {
    const h = harness([], { "trash.list": () => ({ entries }), "trash.restore": () => ({ ok: true, id: "new", title: "New one" }) });
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    el.querySelector<HTMLButtonElement>(".ag-trash-row")!.click();
    await flush();
    expect(h.calls.at(-1)).toEqual({ name: "trash.restore", input: { id: "new" } });
    expect(h.opened).toEqual([{ kind: "session", id: "new" }]);
    expect(h.notices).toEqual(['Restored "New one"']);
  });

  test("restore refusals show their text and open nothing", async () => {
    const h = harness([], { "trash.list": () => ({ entries }), "trash.restore": () => ({ ok: false, error: "exists" }) });
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    el.querySelector<HTMLButtonElement>(".ag-trash-row")!.click();
    await flush();
    expect(h.notices).toEqual(["A session with this id already exists"]);
    expect(h.opened).toEqual([]);
  });

  test("empty trash cancelled makes no call", async () => {
    const h = harness([], { "trash.list": () => ({ entries }), "trash.empty": () => ({ ok: true, count: 2 }) });
    h.answer.ok = false;
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    el.querySelector<HTMLButtonElement>(".ag-trash-empty")!.click();
    await flush();
    expect(h.confirms[0]?.message).toBe("Permanently delete 2 sessions from the trash?");
    expect(h.calls.map((c) => c.name)).toEqual(["trash.list"]);
  });

  test("empty trash confirmed deletes and reloads", async () => {
    let list = entries;
    const h = harness([], {
      "trash.list": () => ({ entries: list }),
      "trash.empty": () => {
        list = [];
        return { ok: true, count: 2 };
      },
    });
    const el = document.createElement("div");
    mountTrash(el, h.ctx);
    await flush();
    el.querySelector<HTMLButtonElement>(".ag-trash-empty")!.click();
    await flush();
    expect(h.notices).toEqual(["Deleted 2 sessions for good."]);
    expect(el.querySelector(".ag-trash-none")).not.toBeNull();
  });
});
