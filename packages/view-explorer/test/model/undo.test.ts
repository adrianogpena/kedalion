import { describe, expect, test } from "bun:test";
import { createUndoStack, inverseOf, MAX_UNDO, type UndoOp } from "../../src/model/undo";

const op = (name: string): UndoOp => ({ kind: "create", project: "p", paths: [name] });

describe("undo", () => {
  test("keeps the last 20 and takes one only once", () => {
    const stack = createUndoStack();
    const ops = Array.from({ length: MAX_UNDO + 1 }, (_, i) => op(`${i}`));
    ops.forEach((o) => stack.push(o));
    expect(stack.last()).toBe(ops.at(-1)!);
    expect(stack.take(ops[0]!)).toBe(false);
    expect(stack.take(ops[1]!)).toBe(true);
    expect(stack.take(ops[1]!)).toBe(false);
  });

  test("inverses", () => {
    expect(inverseOf({ kind: "copy", project: "p", paths: ["a"] })).toEqual([{ route: "files.delete", input: { root: "p", paths: ["a"] } }]);
    expect(inverseOf({ kind: "rename", project: "p", moves: [{ from: "d/a", to: "d/b" }] })).toEqual([
      { route: "files.rename", input: { root: "p", path: "d/b", name: "a" } },
    ]);
    expect(inverseOf({ kind: "move", project: "p", toProject: "q", moves: [{ from: "a", to: "x/a" }, { from: "b", to: "x/b" }] })).toEqual([
      { route: "files.move", input: { root: "q", from: "x/b", to: "b", toRoot: "p" } },
      { route: "files.move", input: { root: "q", from: "x/a", to: "a", toRoot: "p" } },
    ]);
  });
});
