// g17: daily panels, meeting, spellcheck. Spec: dashboard.md L223-229, L248, L266-267, L286, L288.
import { dailyPanelKinds, focusTimerSource, scratchpadSource, snippetsSource, todoSource } from "../daily/sources";
import { meetingKind, meetingSource } from "../meeting/sources";
import { spellcheckKind, spellcheckSource } from "../spellcheck/sources";
import type { DashboardSource, PanelKind } from "../types";

export { applyAll, applyFix, parseLanguages, type Issue, type Language, type SpellResult } from "../spellcheck/model";

/** `meeting`, `todo`, `scratchpad`, `snippets`, `focus-timer`, `spellcheck`. */
export function dailySources(): DashboardSource[] {
  return [meetingSource, todoSource, scratchpadSource, snippetsSource, focusTimerSource, spellcheckSource];
}
export function dailyKinds(): PanelKind[] {
  return [meetingKind, ...dailyPanelKinds, spellcheckKind];
}
