// Trace summary (long tasks, LCP). Spec: browser.md L148.
export type TraceEvent = { name?: string; ph?: string; ts?: number; dur?: number; args?: any };

export interface TraceSummary {
  longTasks: Array<{ durMs: number; atMs: number }>;
  lcpMs?: number;
}

/** Top long tasks (over 50 ms) and the last LCP candidate of a trace; times are relative to the first event. */
export function summarizeTrace(events: TraceEvent[], top = 5): TraceSummary {
  let first = Infinity;
  let nav: number | undefined;
  let lcp: number | undefined;
  const tasks: Array<{ durMs: number; ts: number }> = [];
  for (const e of events) {
    if (typeof e.ts !== "number" || !e.ts) continue;
    if (e.ts < first) first = e.ts;
    if (e.name === "RunTask" && e.ph === "X" && (e.dur ?? 0) > 50_000) tasks.push({ durMs: (e.dur as number) / 1000, ts: e.ts });
    else if (e.name === "navigationStart") nav = e.ts;
    else if (e.name === "largestContentfulPaint::Candidate" && (lcp === undefined || e.ts > lcp)) lcp = e.ts;
  }
  const base = nav ?? first;
  tasks.sort((a, b) => b.durMs - a.durMs);
  return {
    longTasks: tasks.slice(0, top).map((t) => ({ durMs: Math.round(t.durMs), atMs: Math.round((t.ts - first) / 1000) })),
    ...(lcp !== undefined && Number.isFinite(base) ? { lcpMs: Math.round((lcp - base) / 1000) } : {}),
  };
}

export function formatTraceSummary(s: TraceSummary): string {
  const lines = [s.longTasks.length ? "Long tasks (>50 ms), longest first:" : "No tasks over 50 ms."];
  for (const t of s.longTasks) lines.push(`  ${t.durMs} ms at +${t.atMs} ms`);
  lines.push(s.lcpMs !== undefined ? `LCP: ${s.lcpMs} ms after navigation start` : "LCP: not in the trace");
  return lines.join("\n");
}
