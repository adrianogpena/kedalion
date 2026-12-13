/** Pure tab and pane layout (explorer.md L165-182). OLD: packages/ui/src/tabs.ts, split.ts; keep the export names of OLD, except splitRight (dropped). */
import type { Layout, Tab } from "../types";
import { notImplemented } from "../skeleton";

export function newTab<R>(_route: R): Tab<R> {
  return notImplemented("g9");
}
export function singlePane<R>(_tab: Tab<R>): Layout<R> {
  return notImplemented("g9");
}
