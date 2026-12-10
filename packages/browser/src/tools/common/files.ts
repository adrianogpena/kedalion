import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { browserError } from "../../ext/g1";

/** `saveTo`: absolute path required, parent folders created, written atomically (`.kd-tmp` + rename). */
export async function writeSaveTo(path: string, data: string | Uint8Array): Promise<string> {
  if (!isAbsolute(path)) throw browserError("invalid_args", `Pass an absolute path, not ${path}`);
  await writeAtomic(path, data);
  return path;
}

export async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.kd-tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}
