/** What a tab shows (explorer.md L177). */
import { baseName, parentOf } from "../actions/paths";
import { fileIcon } from "../model/icons";
import { distinguishingFolders } from "../model/layout";
import { panesStrings as S } from "../strings/panes";
import { workspaceStrings } from "../strings/workspace";
import type { FileRef, Route, Tab } from "../types";

export interface TabLabel {
  title: string;
  tip: string;
  /** Sprite id without `i-`. */
  icon: string;
}

const iconOf = (name: string): string => fileIcon(name).slice(2);
/** A save target is an absolute path of the OS. */
const targetName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

function labelOf(route: Route, projectName: (id: string) => string): TabLabel {
  const nameOf = (ref: FileRef) => baseName(ref.path) || projectName(ref.project);
  const pathOf = (ref: FileRef) => [projectName(ref.project), ref.path].filter(Boolean).join("/");
  switch (route.kind) {
    case "welcome":
      return { title: S.welcome, tip: S.welcome, icon: "star" };
    case "untitled": {
      const title = route.target ? targetName(route.target) : workspaceStrings.untitled;
      return { title, tip: route.target ?? title, icon: route.target ? iconOf(title) : "file" };
    }
    case "file":
      return { title: nameOf(route), tip: pathOf(route), icon: iconOf(nameOf(route)) };
    case "terminal":
      return { title: S.terminal(nameOf(route)), tip: S.terminal(pathOf(route)), icon: "terminal" };
    case "diff":
      return { title: S.diff(nameOf(route.left), nameOf(route.right)), tip: S.diff(pathOf(route.left), pathOf(route.right)), icon: "compare" };
    case "changes":
      return { title: S.changes(nameOf(route)), tip: S.changes(pathOf(route)), icon: "compare" };
  }
}

/** The labels of all open tabs, by tab id: files of the same name are told apart across the panes. */
export function tabLabels(tabs: readonly Tab<Route>[], projectName: (id: string) => string): Map<string, TabLabel> {
  const labels = tabs.map((t) => labelOf(t.route, projectName));
  const folders = distinguishingFolders(
    tabs.map(({ route }, i) => ({
      title: labels[i]!.title,
      location: route.kind === "file" ? `${projectName(route.project)}/${parentOf(route.path)}` : undefined,
    })),
  );
  return new Map(
    tabs.map((t, i) => {
      const label = labels[i]!;
      const folder = folders[i];
      return [t.id, folder ? { ...label, title: S.sameName(label.title, folder) } : label];
    }),
  );
}
