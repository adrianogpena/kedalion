import type { UndoOp } from "../model/undo";

type Os = "win" | "mac" | "linux";

const trash = (os: Os) => (os === "win" ? "Recycle Bin" : "Trash");
const open = (count: number) => (count === 1 ? "1 open file has unsaved changes" : `${count} open files have unsaved changes`);
const DONE: Record<UndoOp["kind"], string> = { create: "Created", copy: "Pasted", rename: "Renamed", move: "Moved" };
const done = (kind: UndoOp["kind"], what: string) => `${DONE[kind]} ${what}`;

export const actionStrings = {
  items: (count: number) => `${count} items`,
  nameInvalid: "This name is not valid.",
  readOnly: "This item is read-only.",

  newFile: "New file",
  newFolder: "New folder",
  newIn: (dir: string) => `Name of the new item in ${dir}:`,
  renameLabel: (name: string) => `New name of ${name}`,
  done,
  renamed: (name: string) => `Renamed to ${name}`,

  deleteTitle: (name: string) => `Delete ${name}?`,
  deleteBody: (os: Os) => `It moves to the ${trash(os)}. This can’t be undone from here.`,
  dirtyLost: (count: number) => `${open(count)} that will be lost.`,
  deleted: (name: string, os: Os) => `Moved ${name} to the ${trash(os)}`,

  stashed: (mode: "copy" | "cut", what: string) => (mode === "cut" ? `Cut ${what}` : `Copied ${what}`),
  nothingToCopy: "Nothing to copy.",
  nothingToPaste: "Nothing to paste.",
  dirtyTitle: "Unsaved changes",
  dirtyMove: (count: number) => `${open(count)}. ${count === 1 ? "It stays" : "They stay"} open at the new path.`,
  move: "Move",
  existsTitle: "Name already in use",
  existsBody: (name: string) => `"${name}" already exists in the destination.`,
  keepBoth: "Keep both",
  replace: "Replace",
  allTitle: "Do this for all conflicts?",
  allBody: (choice: "keepBoth" | "replace") =>
    choice === "replace" ? "Replace every other item whose name is already in use." : "Keep both for every other item whose name is already in use.",
  all: "For all conflicts",
  onlyThis: "Only this one",
  copying: (what: string) => `Copying ${what}…`,

  undoNothing: "Nothing to undo.",
  undoTitle: "Undo?",
  undoBody: (what: string, os: Os) => `${what} will be moved to the ${trash(os)}.`,
  undo: "Undo",
  undone: (what: string) => `Undone: ${what}`,

  extractTo: "Extract to",
  extractLabel: "Folder name, relative to the archive’s folder:",
  extract: "Extract",
  extracting: (name: string) => `Extracting ${name}…`,
  extracted: (name: string, target: string) => `Extracted ${name} to ${target}`,
  compressing: (name: string) => `Compressing ${name}…`,
  compressed: (name: string) => `Created ${name}`,
  mixedParents: "All items must be in the same folder.",

  copied: "Copied",
  copyFailed: "The path could not be copied.",
  selected: (name: string) => `Selected ${name} for compare`,
  openedSaved: "Opened the saved file; unsaved changes are not shown.",

  menu: {
    label: "File actions",
    open: "Open",
    openSide: "Open to the side",
    showDiff: "Show diff",
    noChanges: "No uncommitted changes",
    noGit: "Not in a Git repository",
    copy: "Copy",
    cut: "Cut",
    paste: "Paste",
    duplicate: "Duplicate",
    rename: "Rename",
    delete: "Delete",
    multiDelete: "Delete one item at a time",
    extractHere: "Extract here",
    extractTo: "Extract to…",
    compress: (format: "zip" | "7z") => `Compress to ${format}`,
    selectForCompare: "Select for compare",
    compareWith: "Compare with selected",
    compareWithName: (name: string) => `Compare with selected (${name})`,
    compareSelected: "Compare selected",
    copyFullPath: "Copy full path",
    copyPath: "Copy relative path",
    terminal: "Open terminal here",
    reveal: (os: Os) => (os === "win" ? "Reveal in File Explorer" : os === "mac" ? "Reveal in Finder" : "Reveal in file manager"),
    openInBrowser: "Open in Kedalion browser",
    openInEditor: (name: string) => `Open in ${name}`,
    openDefault: "Open with default app",
    openRefused: "This file type is not opened from the app.",
  },
};
