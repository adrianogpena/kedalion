export const workspaceStrings = {
  unsavedTitle: "Unsaved changes",
  unsavedOne: (name: string) => `Save the changes to ${name}?`,
  unsavedMany: (names: string[]) => `Save the changes to these ${names.length} files?\n${names.join("\n")}`,
  save: "Save",
  dontSave: "Don't Save",
  untitled: "Untitled",
};
