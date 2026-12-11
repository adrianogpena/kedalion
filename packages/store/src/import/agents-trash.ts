// g16: copies of the old Agents trash (`agents/trash/<id>.jsonl` and `<id>/`) into `<home>/agents-trash/`. The source is never touched.
import { cp, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** An id that is a plain file name: no separators, no `..`. */
export const isSafeTrashId = (id: unknown): id is string => typeof id === "string" && /^[\w][\w.-]*$/.test(id) && !id.includes("..");

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Copies the transcript and the companion folder of one entry; an existing target is left as it is. Returns the number of items copied. */
export async function copyTrashEntry(fromDir: string, toDir: string, id: string): Promise<number> {
  let copied = 0;
  for (const name of [`${id}.jsonl`, id]) {
    const src = join(fromDir, name);
    const dest = join(toDir, name);
    if (!(await exists(src)) || (await exists(dest))) continue;
    await mkdir(toDir, { recursive: true });
    await cp(src, dest, { recursive: true, force: false, errorOnExist: false });
    copied++;
  }
  return copied;
}
