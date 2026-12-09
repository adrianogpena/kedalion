import { windowsHidden } from "./win/hidden";

/** True on Windows when the entry is hidden or system (listings get `hidden:true`); false elsewhere. */
export function isHidden(path: string): boolean {
  return process.platform === "win32" ? windowsHidden(path) : false;
}
