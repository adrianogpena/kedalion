/**
 * g8: Feeds and Daily panels; side panel `fx`. Spec dashboard.md L215-230.
 * Mock: dashboard-panels.js:242-289, 449; dashboard.js:525-528 (focus tick); dashboard-data.js:66-73, 92-97, 287-306.
 */
import { focusPanel } from "../panels/daily/focus";
import { meetingPanel } from "../panels/daily/meeting";
import { scratchpadPanel } from "../panels/daily/scratchpad";
import { snippetsPanel } from "../panels/daily/snippets";
import { todoPanel } from "../panels/daily/todo";
import { fxPanel, fxSide } from "../panels/feeds/fx";
import { rssPanel } from "../panels/feeds/rss";
import { weatherPanel } from "../panels/feeds/weather";
import { registerPanel, registerSide } from "../registry";

/** Registers weather, rss, exchange-rate, meeting, todo, scratchpad, snippets, focus-timer. */
export function registerFeedsDailyPanels(): () => void {
  const offs = [weatherPanel, rssPanel, fxPanel, meetingPanel, todoPanel, scratchpadPanel, snippetsPanel, focusPanel].map((r) => registerPanel(r));
  offs.push(registerSide(fxSide));
  return () => {
    for (const off of offs) off();
  };
}
