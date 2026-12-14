/** Undo of file operations (explorer.md L160), in memory. Delete is not here: the Recycle Bin restores it. */

export const MAX_UNDO = 20;

export type UndoOp =
  /** `project` holds the new entries. */
  | { kind: "create" | "copy"; project: string; paths: string[] }
  /** `toProject` when the entries went to another project. */
  | { kind: "rename" | "move"; project: string; toProject?: string; moves: { from: string; to: string }[] };

/** One call that reverts part of an operation; the caller runs them in order. */
export type UndoStep =
  | { route: "files.delete"; input: { root: string; paths: string[] } }
  | { route: "files.rename"; input: { root: string; path: string; name: string } }
  | { route: "files.move"; input: { root: string; from: string; to: string; toRoot?: string } };

export function inverseOf(op: UndoOp): UndoStep[] {
  if ("paths" in op) return [{ route: "files.delete", input: { root: op.project, paths: [...op.paths] } }];
  const root = op.toProject ?? op.project;
  return [...op.moves].reverse().map(({ from, to }): UndoStep =>
    op.kind === "rename"
      ? { route: "files.rename", input: { root, path: to, name: from.slice(from.lastIndexOf("/") + 1) } }
      : { route: "files.move", input: { root, from: to, to: from, ...(root !== op.project && { toRoot: op.project }) } },
  );
}

export interface UndoStack {
  push(op: UndoOp): void;
  /** The newest op. */
  last(): UndoOp | undefined;
  /** Removes `op` wherever it sits; false when it is already gone. */
  take(op: UndoOp): boolean;
}

export function createUndoStack(): UndoStack {
  const stack: UndoOp[] = [];
  return {
    push: (op) => {
      stack.push(op);
      if (stack.length > MAX_UNDO) stack.shift();
    },
    last: () => stack.at(-1),
    take: (op) => {
      const at = stack.indexOf(op);
      if (at < 0) return false;
      stack.splice(at, 1);
      return true;
    },
  };
}
