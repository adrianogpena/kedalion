// g12: debugger and trace tools. Spec: browser.md L135-149 (§ Debugger and trace). Pause state feeds `service.setPausedProbe`.
// Implemented in ../debug/ (state, tools, trace); this file is the exported surface. Tabs are resolved with getBrowserService() directly (g8 ran in parallel).
// g17: `service.onTabAttach((id, session) => state.attach(id, session))`, `service.setPausedProbe((id) => state.paused(id))`, drop on tab close.
export { breakpointCondition, createDebugState, type BreakpointInfo, type DebugState, type PausedState, type ScriptInfo, filterScripts, resolveScriptUrl } from "../debug/state";
export { createDebugTools, type DebugToolOptions } from "../debug/tools";
export { formatTraceSummary, summarizeTrace, type TraceEvent, type TraceSummary } from "../debug/trace";
