/**
 * The untitled tab (explorer.md L207): the text tab plus what only a scratch buffer needs. Saving and the
 * handover to a file tab are in `state/buffers.ts` and `state/workspace.ts`.
 */
import { navigate } from "../model/layout";
import { explorerUntitledStrings as S } from "@kedalion/strings";
import { mountTextTab, type TextTabOptions, type TextTabView } from "../text";
import type { ExplorerState, Route, StateDeps, Tab } from "../types";
import { baseName } from "../actions/paths";

/**
 * `StateDeps.ask` of the Explorer: a first save of an untitled tab starts in `folder()` (the focused tree's
 * project; none = the purpose's last folder) and filters by the suggested extension.
 */
export function untitledAsk(ask: StateDeps["ask"], folder: () => string | undefined): StateDeps["ask"] {
  return {
    confirm: (opts) => ask.confirm(opts),
    file(opts) {
      if (opts.purpose !== "untitled-save") return ask.file(opts);
      const ext = /\.([^.]+)$/.exec(opts.name ?? "")?.[1];
      const start = opts.start ?? folder();
      return ask.file({
        ...opts,
        ...(start === undefined ? {} : { start }),
        filters: [...(ext ? [{ label: ext.toUpperCase(), extensions: [ext] }] : []), { label: S.allFiles, extensions: [] }],
      });
    },
  };
}

/** `PanesOptions.content` for the route `untitled`; the view stays when a save turns the tab into a file tab. */
export function mountUntitledTab(state: ExplorerState, host: HTMLElement, tab: Tab<Route>, opts: TextTabOptions): TextTabView {
  const { buffers, workspace } = state;
  const view = mountTextTab(state, host, tab, opts);
  const buffer = buffers.of(tab.id)!;
  const status = host.querySelector<HTMLElement>(":scope > .ex-text:last-child > .nc-ed-status")!;

  function drawTarget(): void {
    const scratch = buffer.untitled.get();
    let at = status.querySelector<HTMLElement>('[data-s="target"]');
    if (!scratch) return at?.remove();
    if (!at) {
      at = status.ownerDocument.createElement("span");
      at.dataset.s = "target";
      at.className = "ex-dim";
      status.append(at);
    }
    const text = scratch.target ? baseName(scratch.target) : S.notSaved;
    if (at.textContent !== text) at.textContent = text;
    at.title = scratch.target ?? "";
  }

  // The text tab redraws its status bar on every cursor move, which drops the target.
  const observer = new (host.ownerDocument.defaultView!.MutationObserver)(drawTarget);
  observer.observe(status, { childList: true });

  /** The route keeps the picked syntax and the target, so the stored layout has them. */
  const off = buffer.untitled.subscribe((scratch) => {
    drawTarget();
    if (!scratch) return;
    const { lang, target, saved } = scratch;
    workspace.update((l) => {
      const route: Route = { kind: "untitled", lang, ...(target === undefined ? {} : { target, saved }) };
      return navigate(l, tab.id, route, { replace: true });
    });
  });
  drawTarget();

  return {
    ...view,
    destroy() {
      off();
      observer.disconnect();
      view.destroy();
    },
  };
}
