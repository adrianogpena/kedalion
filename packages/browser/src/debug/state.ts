// Per-tab Debugger domain state (scripts, paused state, breakpoints). Spec: browser.md L135-137.
import type { CdpSession } from "@kedalion/cdp";

export const MAX_SCRIPTS = 5000;

export interface PausedState {
  reason: string;
  callFrames: any[];
  hitBreakpoints: string[];
}

export interface BreakpointInfo {
  id: string;
  tab: string;
  url: string;
  /** 1-based. */
  line: number;
  column?: number;
  condition?: string;
  logMessage?: string;
}

export interface ScriptInfo {
  scriptId: string;
  url: string;
  sourceMapURL?: string;
}

export interface DebugState {
  /** Registers the page listeners of a tab (scripts, paused, resumed); the Debugger domain itself is enabled lazily by `enable`. */
  attach(tabId: string, session: CdpSession): Promise<void>;
  /** Forgets the tab: listeners, scripts, paused state and its breakpoints. */
  drop(tabId: string): void;
  /** Feeds `service.setPausedProbe`. */
  paused(tabId: string): boolean;
  /** Enables the Debugger domain on the tab on first use; a failure is retried on the next call. */
  enable(tabId: string, session: CdpSession): Promise<void>;
  pausedState(tabId: string): PausedState | undefined;
  /** Scripts parsed since the Debugger domain was enabled on the tab. */
  scripts(tabId: string): ScriptInfo[];
  breakpoints: Map<string, BreakpointInfo>;
  /** Called when a tab pauses or resumes. */
  onPausedChange(cb: (tabId: string, paused: boolean, reason?: string) => void): () => void;
}

interface TabDebug {
  session: CdpSession;
  scripts: Map<string, ScriptInfo>;
  paused?: PausedState;
  enabled?: Promise<void>;
  offs: Array<() => void>;
}

export function createDebugState(): DebugState {
  const tabs = new Map<string, TabDebug>();
  const listeners = new Set<(tabId: string, paused: boolean, reason?: string) => void>();
  const breakpoints = new Map<string, BreakpointInfo>();
  const notify = (tabId: string, paused: boolean, reason?: string) => {
    for (const cb of [...listeners]) cb(tabId, paused, reason);
  };

  const drop = (tabId: string): void => {
    const t = tabs.get(tabId);
    if (!t) return;
    for (const off of t.offs) off();
    tabs.delete(tabId);
    for (const [id, b] of breakpoints) if (b.tab === tabId) breakpoints.delete(id);
    if (t.paused) notify(tabId, false);
  };

  const attach = async (tabId: string, session: CdpSession): Promise<void> => {
    drop(tabId);
    const t: TabDebug = { session, scripts: new Map(), offs: [] };
    t.offs.push(
      session.on("Debugger.scriptParsed", (e: any) => {
        if (!e?.scriptId || t.scripts.size >= MAX_SCRIPTS) return;
        t.scripts.set(String(e.scriptId), { scriptId: String(e.scriptId), url: String(e.url ?? ""), ...(e.sourceMapURL ? { sourceMapURL: String(e.sourceMapURL) } : {}) });
      }),
      session.on("Debugger.paused", (e: any) => {
        t.paused = { reason: String(e?.reason ?? "unknown"), callFrames: e?.callFrames ?? [], hitBreakpoints: e?.hitBreakpoints ?? [] };
        notify(tabId, true, t.paused.reason);
      }),
      session.on("Debugger.resumed", () => {
        if (!t.paused) return;
        t.paused = undefined;
        notify(tabId, false);
      }),
    );
    tabs.set(tabId, t);
  };

  return {
    attach,
    drop,
    paused: (tabId) => !!tabs.get(tabId)?.paused,
    pausedState: (tabId) => tabs.get(tabId)?.paused,
    scripts: (tabId) => [...(tabs.get(tabId)?.scripts.values() ?? [])],
    breakpoints,
    async enable(tabId, session) {
      if (!tabs.has(tabId)) await attach(tabId, session);
      const t = tabs.get(tabId)!;
      if (!t.enabled) {
        const p = Promise.resolve(session.send("Debugger.enable")).then(() => undefined);
        t.enabled = p;
        p.catch(() => {
          if (t.enabled === p) t.enabled = undefined;
        });
      }
      return t.enabled;
    },
    onPausedChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

/** The CDP condition of a breakpoint: a logpoint logs and never pauses. */
export function breakpointCondition(condition?: string, logMessage?: string): string | undefined {
  if (!logMessage) return condition || undefined;
  const log = `(console.log(${logMessage}), false)`;
  return condition ? `(${condition}) && ${log}` : log;
}

/** Scripts whose URL or source map URL contains the text (case-insensitive); all when no text. */
export function filterScripts(list: ScriptInfo[], text?: string): ScriptInfo[] {
  const needle = text?.toLowerCase();
  return needle ? list.filter((s) => s.url.toLowerCase().includes(needle) || (s.sourceMapURL ?? "").toLowerCase().includes(needle)) : list;
}

/** The URL a breakpoint should bind to: an exact script URL, else the single script containing the text, else the text itself; several matches are `{error}`. */
export function resolveScriptUrl(list: ScriptInfo[], url: string): { url: string } | { error: string } {
  if (list.some((s) => s.url === url)) return { url };
  const urls = [...new Set(list.filter((s) => s.url && s.url.includes(url)).map((s) => s.url))];
  if (urls.length === 1) return { url: urls[0]! };
  if (urls.length > 1) return { error: `"${url}" matches ${urls.length} scripts; use a longer part of the URL:\n${urls.slice(0, 10).join("\n")}` };
  return { url };
}
