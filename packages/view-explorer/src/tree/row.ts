/** The DOM of one tree row; the roles, the depth and the selection are `virtualTree`'s. */
import { type GitMarks, isIgnored } from "../model/git-marks";
import { fileIcon, folderIcon, isGenerated } from "../model/icons";
import { nodeId, type TreeRow } from "../model/tree";
import type { FindResult } from "../model/find";
import { explorerTreeStrings as S } from "@kedalion/strings";

export interface RowContext {
  rootName: string;
  branch?: string;
  marks: GitMarks;
  find?: FindResult;
  cut: ReadonlySet<string>;
  /** The child file names of a loaded folder, for its icon. */
  childFiles(path: string): string[] | undefined;
}

const SVG = "http://www.w3.org/2000/svg";

function icon(doc: Document, id: string): SVGElement {
  const svg = doc.createElementNS(SVG, "svg") as SVGElement;
  svg.setAttribute("class", "nc-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = doc.createElementNS(SVG, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

function span(doc: Document, className: string, ...children: (Node | string)[]): HTMLSpanElement {
  const el = doc.createElement("span");
  el.className = className;
  el.append(...children);
  return el;
}

/** The name with the find matches marked. */
function marked(doc: Document, name: string, positions: readonly number[] | undefined): (Node | string)[] {
  if (!positions?.length) return [name];
  const from = positions[0]!;
  const to = positions.at(-1)! + 1;
  const mark = doc.createElement("mark");
  mark.textContent = name.slice(from, to);
  return [name.slice(0, from), mark, name.slice(to)];
}

export function renderRow(doc: Document, row: TreeRow, ctx: RowContext): HTMLElement {
  const el = doc.createElement("div");
  const e = row.entry;
  const root = !e;
  const dir = row.kind === "dir";
  const pathOf = (id: string) => id.slice(row.project.length + 1);
  el.dataset.kind = root ? "root" : e.kind;
  el.dataset.path = row.path;
  if (!root) {
    el.draggable = true;
    el.title = row.path + (e.excluded ? S.excluded : "");
  }

  const chev = dir || row.hasChildren;
  el.append(span(doc, chev ? "nc-tree-chev" : "ex-nochev", ...(chev && row.hasChildren ? [icon(doc, "i-chevron-right")] : [])));
  const id = root ? "i-folder" : dir ? folderIcon(e.name, ctx.childFiles(row.path)) : fileIcon(e.name, e.kind);
  el.append(icon(doc, id));

  const nameOf = (path: string, name: string) => marked(doc, name, ctx.find?.matches.get(path));
  const name = span(doc, "nc-tree-name");
  if (root) {
    const b = doc.createElement("b");
    b.textContent = ctx.rootName;
    name.append(b);
  } else if (row.segments) {
    row.segments.forEach((s, i) => {
      if (i) name.append(span(doc, "nc-tree-sep", "/"));
      const seg = span(doc, "nc-tree-seg", ...nameOf(pathOf(s.id), s.name));
      seg.dataset.segment = s.id;
      name.append(seg);
    });
  } else name.append(...nameOf(row.path, e.name));
  el.append(name);

  if (root && ctx.branch) el.append(span(doc, "ex-branch", icon(doc, "i-branch"), ctx.branch));
  if (e?.external) {
    const lock = span(doc, "nc-tree-mark", icon(doc, "i-lock"));
    lock.title = S.readOnlyLink;
    el.append(lock);
  }
  if (e?.kind === "link") {
    const arrow = span(doc, "ex-link", "↗");
    arrow.title = S.link;
    el.append(arrow);
  }
  const count = dir ? ctx.find?.counts.get(row.path) : undefined;
  if (count) el.append(span(doc, "nc-tree-end", String(count)));

  // The root and sealed nodes are never marked (explorer.md L281).
  if (!root && !row.sealed) {
    const file = ctx.marks.files.get(row.path);
    const tone = file?.tone ?? (dir ? ctx.marks.folders.get(row.path) : undefined);
    if (tone) {
      const mark = span(doc, "nc-tree-mark", file?.letter ?? "•");
      mark.dataset.tone = tone === "err" ? "crit" : tone;
      mark.title = file ? S.git(file.letter) : S.containsChanges;
      el.append(mark);
      // A folder keeps only the badge.
      if (!dir) el.dataset.git = tone;
    }
    if (isIgnored(ctx.marks, row.path)) el.dataset.ignored = "";
  }

  if (e && (e.hidden || e.excluded || (dir && isGenerated(e.name)))) el.dataset.dim = "";
  if (ctx.cut.has(nodeId(row.project, row.path))) el.dataset.cut = "";
  return el;
}
