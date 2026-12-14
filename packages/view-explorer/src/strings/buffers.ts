export const buffersStrings = {
  discardTitle: "Discard changes?",
  discardBody: (name: string) => `The unsaved changes of ${name} are lost.`,
  discard: "Discard",
  untitled: "Untitled",
  savedTo: (path: string) => `Saved to ${path}`,
  journalTooLarge: (name: string) => `${name} is too large for crash recovery. Save it to keep your changes.`,
  journalFailed: "Unsaved changes couldn't be stored for crash recovery.",
  journalLoadFailed: "Unsaved changes from the last session couldn't be read.",
  journalDeleteFailed: "A recovered draft couldn't be discarded.",
};
