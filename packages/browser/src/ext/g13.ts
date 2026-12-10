// g13: network, HAR export, intercept, cookies, storage, emulation tools. Spec: browser.md L124-134 (§ Network, HAR and intercept),
// L150-163 (§ Cookies, storage and emulation). Code in ../tools/net and ../tools/state; this file is the exported surface (g16 reuses it).
export { createNetworkTools, dropNetworkMarks, exportHar, networkLine } from "../tools/net/network";
export { MAX_RULES, ruleLine } from "../tools/net/intercept";
export { createStateTools } from "../tools/state/state";
export {
  NO_WEB_STORAGE,
  clearCookies,
  clearStorageKind,
  cookieLine,
  deleteCookie,
  listCookies,
  removeStorageValue,
  setCookie,
  setStorageValue,
  storageSnapshot,
  storageText,
  toCookie,
  type BrowserCookie,
  type BrowserSend,
  type StorageClearKind,
  type StorageSnapshot,
} from "../tools/state/ops";
