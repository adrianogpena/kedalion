const stack: string[] = [];

/** Ids of sessions moved to the trash in this run, newest last; Ctrl+Z restores the top one. */
export const undoStack = {
  push(ids: string[]): void {
    stack.push(...ids);
  },
  top(): string | undefined {
    return stack[stack.length - 1];
  },
  remove(id: string): void {
    const at = stack.lastIndexOf(id);
    if (at >= 0) stack.splice(at, 1);
  },
  clear(): void {
    stack.length = 0;
  },
};
