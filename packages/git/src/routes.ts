import { stat } from "node:fs/promises";
import { route } from "@kedalion/contract";
import type { RouteImpl } from "@kedalion/core";
import { getFiles } from "@kedalion/files";
import { z } from "zod";
import { gitHolder } from "./holder";
import { notADir, type FileFrom } from "./service";

const root = z.string().min(1).max(200);
const rel = z.string().max(4096);
const loose = z.looseObject({});

export const statusRoute = route({
  id: "git.status",
  input: z.strictObject({ root, path: rel.optional(), ignored: z.boolean().optional() }),
  output: loose,
});
export const fileRoute = route({
  id: "git.file",
  input: z.strictObject({ root, path: rel, from: z.enum(["head", "index", "commit", "parent"]), commit: z.string().max(100).optional() }),
  output: loose,
});
export const logRoute = route({
  id: "git.log",
  input: z.strictObject({
    root,
    path: rel,
    skip: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  }),
  output: z.array(loose),
});
export const branchesRoute = route({ id: "git.branches", input: z.strictObject({ root }), output: loose });

/** The absolute folder of a (root id, relative folder) pair. */
async function folderOf(rootId: string, path: string): Promise<string> {
  const loc = await getFiles().fs.locate(rootId, path, { mustExist: true });
  if (!(await stat(loc.real)).isDirectory()) throw notADir();
  return loc.real;
}

/** The real root folder and the confined root-relative path (`/` separators) of a file that may be gone from disk. */
async function fileOf(rootId: string, path: string): Promise<{ cwd: string; path: string }> {
  const loc = await getFiles().fs.locate(rootId, path, { readOut: true });
  return { cwd: loc.realRoot, path: loc.segments.join("/") };
}

export const gitRoutes: RouteImpl[] = [
  {
    def: statusRoute,
    handler: async (i: { root: string; path?: string; ignored?: boolean }) =>
      gitHolder.get().status({ cwd: await folderOf(i.root, i.path ?? ""), ignored: i.ignored }),
  },
  {
    def: fileRoute,
    handler: async (i: { root: string; path: string; from: FileFrom; commit?: string }) => {
      const f = await fileOf(i.root, i.path);
      return gitHolder.get().file({ ...f, from: i.from, commit: i.commit });
    },
  },
  {
    def: logRoute,
    handler: async (i: { root: string; path: string; skip?: number; limit?: number }) => {
      const f = await fileOf(i.root, i.path);
      return gitHolder.get().log({ ...f, skip: i.skip, limit: i.limit });
    },
  },
  {
    def: branchesRoute,
    handler: async (i: { root: string }) => gitHolder.get().branches({ cwd: await folderOf(i.root, "") }),
  },
];
