export const dndStrings = {
  moveTitle: (count: number) => (count === 1 ? "Move item?" : "Move items?"),
  moveBody: (what: string, dest: string) => `Move ${what} into ${dest}?`,
  skip: "Skip",
  skipAll: "Skip every other item whose name is already in use.",
  adding: (done: number, total: number) => `Adding files: ${done} of ${total}`,
  added: (what: string) => `Added ${what}`,
  failed: (count: number, error: string) => `${count === 1 ? "1 file" : `${count} files`} could not be added: ${error}`,
};
