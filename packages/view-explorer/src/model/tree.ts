/** Pure tree rows (explorer.md L142-163). Files of g10: model/{tree,nesting,icons,find,undo,git-marks}.ts. */
import type { FsEntry } from "@kedalion/contract/explorer";
import { notImplemented } from "../skeleton";

/** `<project>:<path>`, the root `<project>:`. */
export const nodeId = (project: string, path: string): string => `${project}:${path}`;

export interface TreeRow {
  id: string;
  project: string;
  path: string;
  /** Absent for the root row. */
  entry?: FsEntry;
  depth: number;
  kind: "file" | "dir";
  open: boolean;
  hasChildren: boolean;
  loading?: boolean;
  /** Compact folders: the joined folders, outermost first; the last one is `id`. */
  segments?: { id: string; name: string }[];
  /** Nested under another file. */
  nested?: boolean;
  /** Below an external link. */
  sealed: boolean;
  /** Cannot be renamed, deleted or copied. */
  locked: boolean;
  posinset: number;
  setsize: number;
}
export interface RowsInput {
  project: string;
  rootName: string;
  /** Loaded folders by path; a missing one that is open shows as loading. */
  folders: ReadonlyMap<string, FsEntry[]>;
  expanded: ReadonlySet<string>;
  compact: boolean;
  nesting?: Record<string, string>;
  /** Find filter: only these ids and forced-open folders. */
  only?: { ids: ReadonlySet<string>; open: ReadonlySet<string> };
}
export function buildRows(_input: RowsInput): TreeRow[] {
  return notImplemented("g10");
}
