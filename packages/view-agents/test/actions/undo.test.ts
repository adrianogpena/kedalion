import { beforeEach, describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { undoDelete } from "../../src/actions/commands";
import { undoStack } from "../../src/actions/undo-stack";
import { harness } from "./fixtures";

useDom();

describe("undoDelete", () => {
  beforeEach(() => undoStack.clear());

  test("empty stack shows a notice and calls nothing", async () => {
    const h = harness([]);
    await undoDelete(h.ctx);
    expect(h.notices).toEqual(["Nothing to restore"]);
    expect(h.calls).toEqual([]);
  });

  test("restores the newest id, opens it and pops it", async () => {
    undoStack.push(["a", "b"]);
    const h = harness([], { "trash.restore": (i: unknown) => ({ ok: true, id: (i as { id: string }).id, title: "T" }) });
    await undoDelete(h.ctx);
    expect(h.calls).toEqual([{ name: "trash.restore", input: { id: "b" } }]);
    expect(h.opened).toEqual([{ kind: "session", id: "b" }]);
    expect(undoStack.top()).toBe("a");
  });

  test("a refusal keeps the id unless the file is gone", async () => {
    undoStack.push(["a"]);
    const h = harness([], { "trash.restore": () => ({ ok: false, error: "exists" }) });
    await undoDelete(h.ctx);
    expect(undoStack.top()).toBe("a");
    const g = harness([], { "trash.restore": () => ({ ok: false, error: "gone" }) });
    await undoDelete(g.ctx);
    expect(undoStack.top()).toBeUndefined();
  });
});
