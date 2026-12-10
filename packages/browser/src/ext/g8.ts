// g8: tool helpers (caller, tab resolution, page session, addresses) + tabs/navigation and reading tools.
// Implemented in ../tools/common/ (session, address, files, tool) and ../tools/page/ (tabs, read, screenshot); this file is the exported surface.
// Spec: browser.md L14-19, L20-40, L77-101, L370-382.
export { checkLocalFile, filePathOf, normaliseAddress } from "../tools/common/address";
export { writeAtomic, writeSaveTo } from "../tools/common/files";
export { callerOf, clampInt, pageSession, readyService, resolveTab, sleep, withTimeout } from "../tools/common/session";
export { ptool } from "../tools/common/tool";
export { createReadTools } from "../tools/page/read";
export { parseClip, pngSize, stampOf } from "../tools/page/screenshot";
export { ageText, BOOT_TITLE, createTabTools, loadReport, navFailure, ownerLabel, staleReasons, tabLine } from "../tools/page/tabs";
