import "./terminal.css";
import { registerSettingsPage } from "../../../ui/src/core/registry";
import { approvalPrefix, registerRowExtras, type RowExtra } from "../../../ui/src/settings/row-extras";
import { explorerTerminalSettingsStrings as S } from "@kedalion/strings";
import { EXPLORER_PAGE } from "./rows";
import { defaultProfileControl, profilesControl, shellPathsControl, type TerminalSettingsDeps } from "./terminal-controls";

export type { TerminalSettingsDeps } from "./terminal-controls";

export const TERMINAL_PAGE = "terminal";

export const TERMINAL_KEYS = [
  "terminal.defaultProfile",
  "terminal.cwd",
  "terminal.profiles",
  "terminal.shellPaths",
  "terminal.shellIntegration",
  "terminal.fontSize",
  "terminal.cursorStyle",
  "terminal.cursorBlink",
  "terminal.copyOnSelect",
  "terminal.rightClickPaste",
  "terminal.ligatures",
  "terminal.scrollbar",
  "terminal.scrollback",
] as const;

export function terminalExtras(deps: TerminalSettingsDeps = {}): Record<string, RowExtra> {
  const D = S.desc;
  const G = S.groups;
  const row = (group: string, description: string, more: RowExtra = {}): RowExtra => ({ page: TERMINAL_PAGE, group, description, ...more });
  return {
    "terminal.defaultProfile": row(G.shells, D.defaultProfile, { kind: "custom", custom: defaultProfileControl(deps) }),
    "terminal.cwd": row(G.shells, D.cwd),
    "terminal.profiles": row(G.shells, D.profiles, { kind: "custom", custom: profilesControl(deps), approval: approvalPrefix("profile:") }),
    "terminal.shellPaths": row(G.shells, D.shellPaths, { kind: "custom", custom: shellPathsControl(), approval: approvalPrefix("shellPath:") }),
    "terminal.shellIntegration": row(G.shells, D.shellIntegration),
    "terminal.fontSize": row(G.text, D.fontSize),
    "terminal.cursorStyle": row(G.text, D.cursorStyle),
    "terminal.cursorBlink": row(G.text, D.cursorBlink),
    "terminal.copyOnSelect": row(G.clipboard, D.copyOnSelect),
    "terminal.rightClickPaste": row(G.clipboard, D.rightClickPaste),
    "terminal.ligatures": row(G.display, D.ligatures),
    "terminal.scrollbar": row(G.display, D.scrollbar),
    "terminal.scrollback": row(G.display, D.scrollback),
  };
}

/** Settings page Terminal with its row extras. Returns the unregister. Spec: terminal.md "Settings". */
export function registerTerminalSettings(deps: TerminalSettingsDeps = {}): () => void {
  const offs = [
    registerRowExtras(terminalExtras(deps)),
    registerSettingsPage({ id: TERMINAL_PAGE, title: S.title, parent: EXPLORER_PAGE, keys: [...TERMINAL_KEYS] }),
  ];
  return () => {
    for (const o of offs) o();
  };
}
