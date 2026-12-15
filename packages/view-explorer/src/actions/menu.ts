/** The context menu of the tree (explorer.md L151, L192, L290-295): which items, in which state. */
import type { EditorInfo } from "@kedalion/contract/explorer";
import { type Association, kindOf } from "../model/kinds";
import { explorerActionStrings as actionStrings } from "@kedalion/strings";
import type { TreeNode } from "../tree/view";
import type { FileRef } from "../types";
import { baseName, type Os, parentOf } from "./paths";

const S = actionStrings.menu;
const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

/** The types `files.open` accepts: `OPENABLE_EXTENSIONS` of `packages/platform/src/open.ts`, which web code cannot import. */
export const OPENABLE = words(
  "txt md markdown log csv tsv json xml yaml yml toml ini sql pdf docx xlsx pptx odt ods odp png jpg jpeg gif webp bmp ico avif tif tiff mp3 wav ogg flac m4a mp4 webm mov mkv avi zip",
);
/** browser.md, File addresses. */
export const BROWSER_TYPES = words("html htm xhtml svg txt json xml png jpg jpeg gif webp");

export function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export interface MenuItem {
  label: string;
  /** Sprite id without `i-`. */
  icon?: string;
  hint?: string;
  title?: string;
  disabled?: boolean;
  danger?: boolean;
  run(): void;
}
export type MenuEntry = MenuItem | "sep";

export interface MenuCommands {
  open(node: TreeNode, side: boolean): void;
  showDiff(node: TreeNode): void;
  create(node: TreeNode, kind: "file" | "dir"): void;
  copy(nodes: TreeNode[]): void;
  cut(nodes: TreeNode[]): void;
  paste(node: TreeNode): void;
  duplicate(node: TreeNode): void;
  rename(node: TreeNode): void;
  remove(node: TreeNode): void;
  extract(node: TreeNode, ask: boolean): void;
  compress(nodes: TreeNode[], format: "zip" | "7z"): void;
  selectForCompare(node: TreeNode): void;
  compare(left: FileRef, right: FileRef): void;
  copyPath(node: TreeNode, full: boolean): void;
  openTerminal(node: TreeNode): void;
  reveal(node: TreeNode): void;
  openInBrowser(node: TreeNode): void;
  openInEditor(node: TreeNode, editor: EditorInfo["id"]): void;
  openDefault(node: TreeNode): void;
}

export interface MenuContext {
  os: Os;
  editors: readonly EditorInfo[];
  canPaste: boolean;
  compareWith?: FileRef;
  associations?: readonly Association[];
  /** `marks` is absent when the decorations are off: then no file counts as unchanged. */
  git: { repo: boolean; marks?: ReadonlyMap<string, unknown> };
}

const isFile = (n: TreeNode): boolean => n.kind === "file";

/** Groups joined by separators; empty groups leave none. */
function grouped(...groups: (MenuItem | false | undefined)[][]): MenuEntry[] {
  return groups
    .map((g) => g.filter((i): i is MenuItem => !!i))
    .filter((g) => g.length)
    .flatMap((g, i): MenuEntry[] => (i ? ["sep", ...g] : g));
}

function compressItems(nodes: TreeNode[], cmd: MenuCommands): MenuItem[] {
  const mixed = new Set(nodes.map((n) => parentOf(n.path))).size > 1;
  const disabled = mixed || nodes.some((n) => n.sealed || n.kind === "root");
  return (["zip", "7z"] as const).map((format) => ({
    label: S.compress(format),
    icon: format === "zip" ? "archive" : undefined,
    disabled,
    title: mixed ? actionStrings.mixedParents : undefined,
    run: () => cmd.compress(nodes, format),
  }));
}

function severalItems(nodes: TreeNode[], cmd: MenuCommands): MenuEntry[] {
  const fixed = nodes.some((n) => n.locked);
  const pair = nodes.length === 2 && nodes.every((n) => isFile(n) && !n.entry?.outside);
  return grouped(
    [{ label: S.compareSelected, icon: "compare", disabled: !pair, run: () => cmd.compare(nodes[0]!, nodes[1]!) }],
    [
      { label: S.copy, icon: "copy", hint: "Ctrl+C", disabled: fixed, run: () => cmd.copy(nodes) },
      { label: S.cut, hint: "Ctrl+X", disabled: fixed, run: () => cmd.cut(nodes) },
    ],
    compressItems(nodes, cmd),
    [{ label: S.delete, icon: "trash", hint: S.multiDelete, danger: true, disabled: true, run: () => {} }],
  );
}

export function menuItems(nodes: TreeNode[], ctx: MenuContext, cmd: MenuCommands): MenuEntry[] {
  if (nodes.length > 1) return severalItems(nodes, cmd);
  const node = nodes[0]!;
  const { sealed, locked } = node;
  const root = node.kind === "root";
  const file = isFile(node);
  const gone = !!node.entry?.outside;
  const ext = extensionOf(node.path);
  const unchanged = !!ctx.git.marks && !ctx.git.marks.has(node.path);
  const picked = ctx.compareWith;
  const samePick = picked?.project === node.project && picked.path === node.path;

  return grouped(
    file
      ? [
          { label: S.open, icon: "file", hint: "Enter", disabled: gone, run: () => cmd.open(node, false) },
          { label: S.openSide, icon: "split-right", hint: "Ctrl+Enter", disabled: gone, run: () => cmd.open(node, true) },
          {
            label: S.showDiff,
            icon: "compare",
            disabled: sealed || !ctx.git.repo || unchanged,
            title: !ctx.git.repo ? S.noGit : unchanged ? S.noChanges : undefined,
            run: () => cmd.showDiff(node),
          },
        ]
      : [],
    [
      { label: actionStrings.newFile, icon: "file-plus", disabled: sealed, run: () => cmd.create(node, "file") },
      { label: actionStrings.newFolder, icon: "folder-plus", disabled: sealed, run: () => cmd.create(node, "dir") },
    ],
    [
      !root && { label: S.copy, icon: "copy", hint: "Ctrl+C", disabled: locked, run: () => cmd.copy([node]) },
      !root && { label: S.cut, hint: "Ctrl+X", disabled: locked, run: () => cmd.cut([node]) },
      { label: S.paste, hint: "Ctrl+V", disabled: sealed || !ctx.canPaste, run: () => cmd.paste(node) },
      !root && { label: S.duplicate, disabled: locked, run: () => cmd.duplicate(node) },
      !root && { label: S.rename, icon: "pencil", hint: "F2", disabled: locked, run: () => cmd.rename(node) },
      !root && { label: S.delete, icon: "trash", hint: "Delete", danger: true, disabled: locked, run: () => cmd.remove(node) },
    ],
    file && kindOf(node.path, ctx.associations) === "archive"
      ? [
          { label: S.extractHere, icon: "archive", disabled: sealed, run: () => cmd.extract(node, false) },
          { label: S.extractTo, disabled: sealed, run: () => cmd.extract(node, true) },
        ]
      : [],
    root ? [] : compressItems([node], cmd),
    file
      ? [
          { label: S.selectForCompare, icon: "compare", disabled: gone, run: () => cmd.selectForCompare(node) },
          {
            label: picked ? S.compareWithName(baseName(picked.path)) : S.compareWith,
            disabled: gone || !picked || samePick,
            run: () => cmd.compare(picked!, node),
          },
        ]
      : [],
    [
      { label: S.copyFullPath, run: () => cmd.copyPath(node, true) },
      !root && { label: S.copyPath, run: () => cmd.copyPath(node, false) },
    ],
    [
      !file && { label: S.terminal, icon: "terminal", disabled: sealed, run: () => cmd.openTerminal(node) },
      { label: S.reveal(ctx.os), disabled: sealed, run: () => cmd.reveal(node) },
      file && BROWSER_TYPES.has(ext) && { label: S.openInBrowser, icon: "globe", disabled: gone, run: () => cmd.openInBrowser(node) },
      ...ctx.editors
        .filter((e) => e.path !== null)
        .map((e) => ({ label: S.openInEditor(e.name), disabled: sealed, run: () => cmd.openInEditor(node, e.id) })),
      file && {
        label: S.openDefault,
        disabled: sealed || !OPENABLE.has(ext),
        title: OPENABLE.has(ext) ? undefined : S.openRefused,
        run: () => cmd.openDefault(node),
      },
    ],
  );
}
