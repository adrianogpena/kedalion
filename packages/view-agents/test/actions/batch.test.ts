import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { mountBatchBar } from "../../src/actions/batch";
import { sessionActions } from "../../src/actions/session";
import { harness, session } from "./fixtures";

useDom();

describe("batch run", () => {
  test("stop counts external and idle sessions as skipped", async () => {
    const h = harness([session({ id: "a", live: true }), session({ id: "b", external: true }), session({ id: "c" })], {
      "session.stop": () => ({ ok: true, removed: false }),
    });
    const r = await sessionActions(h.ctx).run("batchStop", ["a", "b", "c"]);
    expect(r.message).toBe("Stopped 1 · 2 skipped");
    expect(h.calls.length).toBe(1);
  });

  test("stop with nothing running", async () => {
    const h = harness([session({ id: "a" })]);
    const r = await sessionActions(h.ctx).run("batchStop", ["a"]);
    expect(r.message).toBe("None of the selected sessions were running");
  });

  test("stop with one failure continues and reports it", async () => {
    const h = harness([session({ id: "a", live: true }), session({ id: "b", live: true })], {
      "session.stop": (i) => {
        if ((i as { sessionId: string }).sessionId === "a") throw new Error("boom");
        return { ok: true, removed: false };
      },
    });
    const r = await sessionActions(h.ctx).run("batchStop", ["a", "b"]);
    expect(r.message).toBe("Stopped 1 · 1 skipped");
    expect(h.errors).toContain("boom");
  });

  test("archive skips working sessions and clears the selection", async () => {
    const h = harness([session({ id: "a" }), session({ id: "b", live: true, status: "running" })], { "sessionState.patch": () => ({ ok: true }) });
    h.ctx.selection.set(["a", "b"]);
    const r = await sessionActions(h.ctx).run("batchArchive", ["a", "b"]);
    expect(r.message).toBe("Archived 1 · 1 skipped (working)");
    expect(h.ctx.selection.get()).toEqual([]);
  });

  test("archive of only working sessions", async () => {
    const h = harness([session({ id: "b", live: true, status: "needs-you" })]);
    const r = await sessionActions(h.ctx).run("batchArchive", ["b"]);
    expect(r.message).toBe("Nothing archived — 1 working");
  });

  test("unarchive when everything is archived", async () => {
    const h = harness([session({ id: "a", archived: true }), session({ id: "b", archived: true })], { "sessionState.patch": () => ({ ok: true }) });
    const r = await sessionActions(h.ctx).run("batchArchive", ["a", "b"]);
    expect(r.message).toBe("Unarchived 2");
  });

  test("delete skips working before the call and adds the server skips", async () => {
    const h = harness([session({ id: "a" }), session({ id: "b" }), session({ id: "c", live: true })], {
      "session.delete": () => ({ deleted: ["a"], skipped: [{ id: "b", error: "running" }] }),
    });
    const r = await sessionActions(h.ctx).run("batchDelete", ["a", "b", "c"]);
    expect(r.message).toBe("Moved 1 to the trash · 2 skipped");
    expect((h.calls[0]?.input as { ids: string[] }).ids).toEqual(["a", "b"]);
  });

  test("delete with nothing deletable makes no call", async () => {
    const h = harness([session({ id: "c", live: true })]);
    const r = await sessionActions(h.ctx).run("batchDelete", ["c"]);
    expect(r.message).toBe("Nothing deletable in the selection (1 skipped)");
    expect(h.calls).toEqual([]);
  });
});

describe("mountBatchBar", () => {
  test("shows the count and Unarchive, hides when empty, Clear empties", () => {
    const h = harness([session({ id: "a", archived: true }), session({ id: "b", archived: true })]);
    const el = document.createElement("div");
    const stop = mountBatchBar(el, h.ctx);
    const bar = el.querySelector<HTMLElement>(".ag-batch")!;
    expect(bar.hidden).toBe(true);
    h.ctx.selection.set(["a", "b", "ghost"]);
    expect(bar.hidden).toBe(false);
    expect(bar.querySelector(".ag-batch-count")?.textContent).toBe("2 selected");
    const names = [...bar.querySelectorAll("button")].map((b) => b.textContent);
    expect(names).toEqual(["Stop", "Unarchive", "Delete", "Clear"]);
    [...bar.querySelectorAll("button")].find((b) => b.textContent === "Clear")!.click();
    expect(h.ctx.selection.get()).toEqual([]);
    expect(bar.hidden).toBe(true);
    stop();
    expect(el.querySelector(".ag-batch")).toBeNull();
  });
});
