/** A blocking error box on Windows (for failures before a window exists); stderr elsewhere. */
export function showError(title: string, message: string): void {
  if (process.platform === "win32") {
    try {
      (require("./win/show-error") as typeof import("./win/show-error")).messageBox(title, message);
      return;
    } catch {
      // fall through to stderr
    }
  }
  console.error(`${title}: ${message}`);
}
