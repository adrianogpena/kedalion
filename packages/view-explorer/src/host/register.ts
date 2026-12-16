/**
 * Registers the view `explorer`. A pop-out holds the whole view, so one Explorer exists at a time: while
 * it is popped out the main page drops its own, and makes a fresh one from the stored state on return.
 */
import { declareCommands, registerView } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { rpc, type RouteShape } from "../../../ui/src/core/rpc";
import { onTopic, popout } from "../../../ui/src/core/socket";
import { registerExplorerSettings, registerTerminalSettings } from "../settings";
import { explorerHostStrings as S } from "@kedalion/strings";
import { registerExplorerAsks } from "./asks";
import { registerExplorerCommands } from "./commands";
import { createExplorer, type ExplorerHost, type ExplorerHostOptions } from "./view";

/** Returns the unregister. */
export function registerExplorerView(options: ExplorerHostOptions = {}): () => void {
  let explorer: ExplorerHost | undefined;
  let popped = new Set<unknown>();

  /** The Browser view in this window, else its own window. */
  const showBrowser = () => {
    if (popout === undefined && !popped.has("browser")) return go("browser");
    void rpc<RouteShape>("window.popOut", { view: "browser" }).catch(() => {});
  };
  const drop = () => {
    explorer?.destroy();
    explorer = undefined;
  };

  const offs = [
    declareCommands(() => registerExplorerCommands(() => undefined)),
    registerExplorerSettings(),
    registerTerminalSettings(),
    registerExplorerAsks(() => explorer?.state),
    onTopic("windows", (data) => {
      popped = new Set(Array.isArray(data) ? data.map((w) => (w as { view?: unknown } | null)?.view) : []);
      // The server flushed the drafts before the pop-out opened.
      if (popout === undefined && popped.has("explorer")) drop();
    }),
    registerView({
      id: "explorer",
      title: S.viewTitle,
      icon: "explorer-folder",
      mount(el) {
        explorer ??= createExplorer(el.ownerDocument, { showBrowser, ...options });
        explorer.attach(el);
        const mounted = explorer;
        return () => mounted.detach();
      },
    }),
  ];

  return () => {
    for (const off of offs) off();
    drop();
  };
}
