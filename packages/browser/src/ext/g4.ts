// g4: launch glue: profile lock, stale browsers, executable, death counter, saved tabs, download names.
// Spec: browser.md L277-298; lifecycle.md L88, L99, L102. Implementation in ../launch/.
export { type LockDeps, acquireLock, killStaleBrowsers, releaseLock } from "../launch/lock";
export { createDeathCounter, resolveExecutable } from "../launch/executable";
export { type SavedTab, createSavedTabs } from "../launch/saved-tabs";
export { sanitiseFileName, uniquePath } from "../launch/names";
