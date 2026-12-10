// g6: in-page library, injection, snapshot rendering. Spec: browser.md L267-276, L92-101.
// Implemented in ../page/ (page-lib.ts, inject.ts, snapshot.ts); this file is the exported surface.
import { PAGE_LIB, PAGE_LIB_VERSION } from "../page/page-lib";

export { PAGE_LIB_VERSION };
export { callKd, installPageLib, KD_TIMEOUT_MS, kdExpression } from "../page/inject";
export {
  challengeNote,
  clampMaxChars,
  CLICKABLE_GROUP_PREVIEW,
  DEFAULT_CLICKABLE_LIMIT,
  DEFAULT_IMAGE_PREVIEW,
  DEFAULT_LINK_LIMIT,
  DEFAULT_SNAPSHOT_CHARS,
  imageLine,
  renderGrids,
  renderSnapshot,
  SNAPSHOT_SECTIONS,
  spriteLine,
} from "../page/snapshot";
export type { PageGrid, PageImage, PageImages, PageSnapshot, PageSprite, RenderOptions, SnapshotSection } from "../page/snapshot";

/** The in-page library as one JS expression that returns `window.__kd` (a string, not bundled TS). */
export function pageLibSource(): string {
  return PAGE_LIB;
}
