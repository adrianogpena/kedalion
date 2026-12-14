/** Archive, env and HTML viewers. */
export const previewStrings = {
  archive: {
    kind: "Archive",
    filter: "Filter entries",
    name: "Name",
    size: "Size",
    modified: "Modified",
    encrypted: "Encrypted",
    truncated: "Showing the first 20,000 entries",
    none: "No entries match.",
    summary: (shown: number, total: number, files: number, size: string) =>
      `${shown === total ? `${total} entries` : `${shown} of ${total} entries`} · ${files} files · ${size} unpacked`,
  },
  env: {
    revealAll: "Reveal all",
    hideAll: "Hide all",
    reveal: (key: string) => `Reveal ${key}`,
    hide: (key: string) => `Hide ${key}`,
    note: "Values are masked until revealed.",
    empty: "Nothing to show",
  },
  html: {
    unsaved: "Unsaved changes are shown with scripts blocked; save the file to run them.",
    noTicket: "Scripts are blocked: the page could not be served.",
  },
};
