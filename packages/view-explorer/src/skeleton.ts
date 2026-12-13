/** Marks a part that a plan group still has to build. The last group deletes this file. */
export function notImplemented(group: string): never {
  throw new Error(`Not implemented yet (${group}).`);
}
