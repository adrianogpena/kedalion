/** Pure tree rows (explorer.md L142-163). Files of g10: model/{tree,nesting,icons,find,undo,git-marks}.ts. */
import type { FsEntry } from "@kedalion/contract/explorer";
import { FileNesting } from "./nesting";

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

interface Item {
  entry: FsEntry;
  path: string;
  dir: boolean;
  nested?: Item[];
}

const isDir = (e: FsEntry): boolean => e.kind === "dir" || e.target === "dir";
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
const throughLink = (e: FsEntry): boolean => !!e.external || !!e.readOnly;

export function buildRows(input: RowsInput): TreeRow[] {
  const { project, rootName, folders, expanded, compact, only } = input;
  const nester = input.nesting && new FileNesting(input.nesting);
  const rows: TreeRow[] = [];
  const shows = (item: Item): boolean => {
    if (!only) return true;
    const id = nodeId(project, item.path);
    return only.ids.has(id) || only.open.has(id) || !!item.nested?.some(shows);
  };

  /** The items of a loaded folder: nesting applied, then the find filter. */
  const itemsOf = (path: string, name: string): Item[] => {
    let items: Item[] = (folders.get(path) ?? []).map((entry) => ({ entry, path: join(path, entry.name), dir: isDir(entry) }));
    if (nester) {
      const files = new Map(items.filter((i) => !i.dir).map((i) => [i.entry.name, i]));
      const hidden = new Set<Item>();
      for (const [parent, children] of nester.nest([...files.keys()], name)) {
        if (!children.size) continue;
        const nested = [...children].map((c) => files.get(c)!);
        files.get(parent)!.nested = nested;
        for (const child of nested) hidden.add(child);
      }
      if (hidden.size) items = items.filter((i) => !hidden.has(i));
    }
    return only ? items.filter(shows) : items;
  };

  const push = (row: Omit<TreeRow, "id" | "project" | "sealed" | "locked">, sealed: boolean): void => {
    const e = row.entry;
    const broken = !!e?.outside || !!e?.readOnly;
    rows.push({
      ...row,
      id: nodeId(project, row.path),
      project,
      // An external link itself is never written through either.
      sealed: sealed || broken || !!e?.external,
      locked: !e || broken,
    });
  };

  const walk = (items: Item[], depth: number, sealed: boolean): void => {
    items.forEach((first, index) => {
      const place = { posinset: index + 1, setsize: items.length };
      if (!first.dir) {
        const id = nodeId(project, first.path);
        const nested = (only ? first.nested?.filter(shows) : first.nested) ?? [];
        const open = nested.length > 0 && (!!only || expanded.has(id));
        push({ path: first.path, entry: first.entry, depth, kind: "file", open, hasChildren: nested.length > 0, ...place }, sealed);
        if (!open) return;
        nested.forEach((child, i) =>
          push(
            { path: child.path, entry: child.entry, depth: depth + 1, kind: "file", open: false, hasChildren: false, nested: true, posinset: i + 1, setsize: nested.length },
            sealed,
          ),
        );
        return;
      }
      let last = first;
      let below = sealed;
      let segments: TreeRow["segments"];
      let children: Item[] | undefined;
      let open = false;
      for (;;) {
        const id = nodeId(project, last.path);
        open = !last.entry.outside && (expanded.has(id) || !!only?.open.has(id));
        children = folders.has(last.path) ? itemsOf(last.path, last.entry.name) : undefined;
        const single = compact && open && children?.length === 1 ? children[0]! : undefined;
        if (!single?.dir) break;
        segments ??= [{ id, name: last.entry.name }];
        segments.push({ id: nodeId(project, single.path), name: single.entry.name });
        below ||= throughLink(last.entry);
        last = single;
      }
      push(
        {
          path: last.path,
          entry: last.entry,
          depth,
          kind: "dir",
          open,
          hasChildren: children ? children.length > 0 : !last.entry.outside,
          ...(open && !children && { loading: true }),
          ...(segments && { segments }),
          ...place,
        },
        below,
      );
      if (open && children) walk(children, depth + 1, below || throughLink(last.entry));
    });
  };

  const rootId = nodeId(project, "");
  const open = expanded.has(rootId) || !!only?.open.has(rootId);
  const loaded = folders.has("");
  const top = loaded ? itemsOf("", rootName) : [];
  push(
    { path: "", depth: 0, kind: "dir", open, hasChildren: !loaded || top.length > 0, ...(open && !loaded && { loading: true }), posinset: 1, setsize: 1 },
    false,
  );
  if (open) walk(top, 1, false);
  return rows;
}

/** The row holding `id` (as itself or a compact segment); `segment` is -1 for a row without segments. */
export function locate(rows: readonly TreeRow[], id: string): { index: number; segment: number } | undefined {
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    const segment = row.segments?.findIndex((s) => s.id === id) ?? -1;
    if (segment >= 0 || row.id === id) return { index, segment };
  }
  return undefined;
}

export function nextId(rows: readonly TreeRow[], id: string): string | undefined {
  const at = locate(rows, id);
  return at && rows[at.index + 1]?.id;
}

export function prevId(rows: readonly TreeRow[], id: string): string | undefined {
  const at = locate(rows, id);
  return at && rows[at.index - 1]?.id;
}

function parentIndex(rows: readonly TreeRow[], index: number): number {
  const depth = rows[index]!.depth;
  let i = index - 1;
  while (i >= 0 && rows[i]!.depth >= depth) i--;
  return i;
}

/** The segment before `id` in its compact row, else the parent row. */
export function parentId(rows: readonly TreeRow[], id: string): string | undefined {
  const at = locate(rows, id);
  if (!at) return undefined;
  if (at.segment > 0) return rows[at.index]!.segments![at.segment - 1]!.id;
  return rows[parentIndex(rows, at.index)]?.id;
}

/** The next segment of a compact row, else the first visible child. */
export function firstChildId(rows: readonly TreeRow[], id: string): string | undefined {
  const at = locate(rows, id);
  if (!at) return undefined;
  const row = rows[at.index]!;
  if (row.segments && at.segment >= 0 && at.segment < row.segments.length - 1) return row.segments[at.segment + 1]!.id;
  const next = rows[at.index + 1];
  return next && next.depth > row.depth ? next.id : undefined;
}

/** The row ids from one to the other, both included, in display order; just `to` when either is not shown. */
export function rangeIds(rows: readonly TreeRow[], from: string, to: string): string[] {
  const a = locate(rows, from);
  const b = locate(rows, to);
  if (!a || !b) return [to];
  return [...new Set(rows.slice(Math.min(a.index, b.index), Math.max(a.index, b.index) + 1).map((r) => r.id))];
}

/** `id` is `ancestor` or one of its visible descendants; a compact segment is inside the ones before it. */
export function isInside(rows: readonly TreeRow[], id: string, ancestor: string): boolean {
  const at = locate(rows, id);
  if (!at) return id === ancestor;
  let { index } = at;
  const own = rows[index]!;
  if (own.segments ? own.segments.slice(0, at.segment + 1).some((s) => s.id === ancestor) : own.id === ancestor) return true;
  while ((index = parentIndex(rows, index)) >= 0) {
    const row = rows[index]!;
    if (row.id === ancestor || row.segments?.some((s) => s.id === ancestor)) return true;
  }
  return false;
}
