const FILES = ["favorites-list", "address-bar", "tab-strip", "popover-menu", "browser-viewport-frame"];
let runs = 0;

/** Defines the Nocturne elements in the current test window; call first in beforeAll, after useDom(). Each test file has its own window, while the modules are cached for the whole process. */
export async function loadElements(): Promise<void> {
  const stamp = ++runs;
  for (const file of FILES) await import(`../../nocturne/src/${file}.js?w=${stamp}`);
}
