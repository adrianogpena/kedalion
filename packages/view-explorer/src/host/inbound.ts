/** Inbound opens: "Open in Kedalion" and `kedalion://explorer?path=` (explorer.md L193). */
import { explorerHostStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef } from "../types";

const TICKETS_ROOT = "kedalion-tickets";
const ABSOLUTE = /^([a-z]:[\\/]|[\\/])/i;

export interface Inbound {
  /** Absent: `path` must be absolute. */
  project?: string;
  path: string;
  line?: number;
}

/** The route params `{project?, path | open, line?}`; `path:12` also gives the line. */
export function parseInbound(params: URLSearchParams): Inbound | undefined {
  let path = params.get("open") ?? params.get("path");
  const project = params.get("project") ?? undefined;
  if (path === null || (path === "" && !project)) return undefined;
  let line = Number(params.get("line"));
  const suffix = /:(\d+)$/.exec(path);
  if (suffix) {
    path = path.slice(0, suffix.index);
    line ||= Number(suffix[1]);
  }
  return { ...(project ? { project } : {}), path, ...(Number.isInteger(line) && line >= 1 ? { line } : {}) };
}

function refOf(state: Pick<ExplorerState, "projects">, { project, path }: Inbound): FileRef | string {
  if (ABSOLUTE.test(path)) return state.projects.locate(path) ?? S.outside;
  if (!project) return S.notAbsolute;
  if (project !== TICKETS_ROOT && !state.projects.get(project)) return S.outside;
  return { project, path: path.replace(/\\/g, "/").replace(/\/+$/, "") };
}

/** A file opens at its line and is revealed; a folder is revealed and expanded, with no tab. */
export async function openInbound(
  state: ExplorerState,
  target: Inbound,
  reveal: (ref: FileRef, opts: { open?: boolean }) => Promise<void>,
): Promise<void> {
  await state.ready;
  const ref = refOf(state, target);
  if (typeof ref === "string") return state.deps.notify.notice(ref);
  let folder = ref.path === "";
  if (!folder) {
    try {
      const entry = await state.deps.call("files.stat", { root: ref.project, path: ref.path });
      folder = entry.kind === "dir" || entry.target === "dir";
    } catch (error) {
      return state.deps.notify.notice(error instanceof Error ? error.message : String(error));
    }
  }
  if (folder) return reveal(ref, { open: true });
  state.workspace.openFile(ref, target.line === undefined ? {} : { line: target.line });
  if (ref.project !== TICKETS_ROOT) await reveal(ref, {});
}
