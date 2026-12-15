/** The two texts of a diff tab (explorer.md L268-273), or the message shown instead. */
import type { ReadResult } from "../../../contract/src/explorer";
import { RpcError } from "../../../ui/src/core/rpc";
import { toEditor } from "../model/save-text";
import { explorerDiffStrings as S } from "@kedalion/strings";
import type { FileRef, Route, StateDeps } from "../types";

export type DiffRoute = Extract<Route, { kind: "diff" | "changes" }>;
/** What a `changes` tab compares the disk with: the last commit, the index, or a commit hash. */
export type DiffBase = "head" | "index" | (string & {});

export type DiffSides = { before: string; after: string; truncated: boolean } | { message: string };

type Call = StateDeps["call"];

const readFile = (call: Call, ref: FileRef): Promise<ReadResult> => call("files.read", { root: ref.project, path: ref.path });

async function workingText(call: Call, ref: FileRef): Promise<ReadResult | { text: ""; truncated: false }> {
  try {
    return await readFile(call, ref);
  } catch (e) {
    if (e instanceof RpcError && e.code === "fileNotFound") return { text: "", truncated: false };
    throw e;
  }
}

/** Against HEAD a renamed file is compared with its old path. */
async function changesSides(call: Call, ref: FileRef, base: DiffBase): Promise<DiffSides> {
  const from = base === "head" ? "head" : base === "index" ? "index" : "commit";
  const status = from === "head" ? await call("git.status", { root: ref.project }) : undefined;
  const path = status?.files.find((f) => f.path === ref.path && f.origPath !== undefined)?.origPath ?? ref.path;
  const [before, after] = await Promise.all([
    call("git.file", { root: ref.project, path, from, ...(from === "commit" ? { commit: base } : {}) }),
    workingText(call, ref),
  ]);
  if ("binary" in before || "binary" in after) return { message: S.binary };
  if ("tooLarge" in before) return { message: S.tooLarge };
  const original = toEditor("text" in before ? before.text : "");
  const modified = toEditor(after.text);
  if ("text" in before && !after.truncated && original === modified) return { message: base === "head" ? S.noChanges : S.noDifferences };
  return { before: original, after: modified, truncated: after.truncated };
}

async function compareSides(call: Call, left: FileRef, right: FileRef): Promise<DiffSides> {
  const [a, b] = await Promise.all([readFile(call, left), readFile(call, right)]);
  if ("binary" in a || "binary" in b) return { message: S.compareBinary };
  const before = toEditor(a.text);
  const after = toEditor(b.text);
  const truncated = a.truncated || b.truncated;
  if (!truncated && before === after) return { message: S.noDifferences };
  return { before, after, truncated };
}

/** Rejects with the `RpcError` of a failed read or git call. */
export function loadSides(call: Call, route: DiffRoute, base: DiffBase): Promise<DiffSides> {
  return route.kind === "changes" ? changesSides(call, { project: route.project, path: route.path }, base) : compareSides(call, route.left, route.right);
}
