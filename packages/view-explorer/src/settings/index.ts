import { registerSettingsPage } from "../../../ui/src/core/registry";
import { registerRowExtras } from "../../../ui/src/settings/row-extras";
import { explorerSettingsStrings as S } from "@kedalion/strings";
import type { ExplorerSettingsDeps } from "./controls";
import { EDITOR_KEYS, EDITOR_PAGE, EXPLORER_KEYS, EXPLORER_PAGE, explorerExtras } from "./rows";

export { parseReadingWidth, type ExplorerSettingsDeps } from "./controls";
export { EDITOR_KEYS, EDITOR_PAGE, EXPLORER_KEYS, EXPLORER_PAGE } from "./rows";

/** Settings pages Explorer and Explorer > Editor with their row extras. Returns the unregister. Spec: explorer.md "Settings". */
export function registerExplorerSettings(deps: ExplorerSettingsDeps = {}): () => void {
  const offs = [
    registerRowExtras(explorerExtras(deps)),
    registerSettingsPage({ id: EXPLORER_PAGE, title: S.explorerTitle, keys: [...EXPLORER_KEYS] }),
    registerSettingsPage({ id: EDITOR_PAGE, title: S.editorTitle, parent: EXPLORER_PAGE, keys: [...EDITOR_KEYS] }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
export { registerTerminalSettings, TERMINAL_KEYS, TERMINAL_PAGE, type TerminalSettingsDeps } from "./terminal";
