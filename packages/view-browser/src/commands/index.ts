import { registerCommand } from "../../../ui/src/core/registry";
import type { KeyCommand } from "../../../ui/src/keys/bindings";
import type { TabActions } from "../tabs";
import type { BrowserCtx } from "../ctx";
import { browserHostStrings as S } from "@kedalion/strings";

export interface BrowserParts {
  ctx: BrowserCtx;
  actions: TabActions;
  focusAddress(): void;
  /** Opens or closes the DevTools dock; does nothing with no tab. */
  toggleDevtools(): void;
}

type Nav = "back" | "forward";

/** Registers the `browser.*` commands with their default keys; `get` returns the mounted view, or undefined. Returns the cleanup. */
export function registerBrowserCommands(get: () => BrowserParts | undefined): () => void {
  const offs: Array<() => void> = [];
  const add = (id: string, title: string, keys: string[], run: (p: BrowserParts) => unknown): void => {
    const def: KeyCommand = {
      id: `browser.${id}`,
      title,
      scope: "browser",
      keys,
      inInput: true,
      run: () => {
        const p = get();
        return p ? run(p) : undefined;
      },
    };
    offs.push(registerCommand(def));
  };
  const nav = (p: BrowserParts, action: Nav): Promise<unknown> | undefined => {
    const id = p.ctx.store.activeId.get();
    if (id === undefined) return undefined;
    return p.ctx.call("tabs.navigate", { id, action }).catch((e: unknown) => p.ctx.error(e instanceof Error && e.message ? e.message : undefined));
  };

  add("focusUrl", S.cmdFocusUrl, ["Ctrl+L"], (p) => p.focusAddress());
  add("newTab", S.cmdNewTab, ["Ctrl+T"], (p) => p.actions.newTab().then(() => p.focusAddress()));
  add("closeTab", S.cmdCloseTab, ["Ctrl+W"], (p) => p.actions.close());
  add("nextTab", S.cmdNextTab, ["Ctrl+Tab"], (p) => p.actions.next());
  add("prevTab", S.cmdPrevTab, ["Ctrl+Shift+Tab"], (p) => p.actions.prev());
  add("reload", S.cmdReload, ["F5", "Ctrl+R"], (p) => p.actions.reload());
  add("devtools", S.cmdDevtools, ["F12"], (p) => p.toggleDevtools());
  add("back", S.cmdBack, ["Alt+ArrowLeft"], (p) => nav(p, "back"));
  add("forward", S.cmdForward, ["Alt+ArrowRight"], (p) => nav(p, "forward"));

  return () => {
    for (const off of offs) off();
  };
}
