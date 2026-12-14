export const navStrings = {
  path: "Path",
  tickets: "tickets",
  folder: (name: string) => `Contents of ${name}`,
  emptyFolder: "Empty folder",

  heading: "Explorer",
  intro: "Pick a file in the tree, or start with a scratch tab.",
  /** Label, then the chords; the keys of one chord are joined with "+". */
  hints: [
    ["Quick open", "Ctrl+P"],
    ["Search in files", "Ctrl+Shift+F"],
    ["Find in tree (tree focused)", "Ctrl+F"],
    ["Toggle sidebar", "Ctrl+B"],
    ["Save", "Ctrl+S"],
    ["Save all", "Ctrl+K S"],
    ["Reveal active file", "Ctrl+K Ctrl+E"],
    ["Undo a tree action (tree focused)", "Ctrl+Z"],
  ] as const,

  recovered: "Recovered buffers",
  untitled: (target?: string) => (target ? `Untitled (${target})` : "Untitled"),
  saved: (bytes: number, when: string) => `${bytes} bytes · saved ${when}`,
  open: "Open",
  discard: "Discard",
  discardTitle: "Discard changes?",
  discardMessage: (name: string) => `The unsaved changes of ${name} are lost.`,
  recent: "Recent files",
  projects: "Projects",
  addProject: "Add project",
};
