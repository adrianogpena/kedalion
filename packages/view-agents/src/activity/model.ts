import type { SubagentInfo, TraceStep } from "@kedalion/contract/agents";

export interface Step {
  kind: "user" | "assistant" | "tool" | "thinking";
  label: string;
  tool?: string;
  area?: string;
  error?: boolean;
  pending?: boolean;
  ts?: number;
  sidechain?: boolean;
  source?: unknown;
  messageId?: string;
  model?: string;
  modelFrom?: string;
  contextPercent?: number;
  durationMs?: number;
  toolUseId?: string;
  subagent?: { background?: boolean; workflow?: { runId?: string } };
  notice?: { toolUseId: string };
}

export const asSteps = (steps: TraceStep[]): Step[] => steps as unknown as Step[];

/** Stations clockwise from the top. */
export const STATIONS = ["you", "model", "skills", "agents", "shell", "web", "browser", "files", "memory"] as const;

export const ICONS: Record<string, string> = {
  you: "send",
  model: "target",
  shell: "terminal",
  files: "file",
  agents: "bot",
  browser: "globe",
  web: "globe",
};

export const ROUTE_HOLD_MS = 40_000;
export const ROUTE_FADE_MS = 20_000;
export const ROUTE_LEGS = 6;
export const FEED_ROWS = 16;

export interface StationState {
  count: number;
  running: number;
  since?: number;
  errors: number;
}

export interface RouteLeg {
  from: string;
  to: string;
  ts: number;
  opacity: number;
  key: number;
}

export interface FeedRow {
  i: number;
  status: "run" | "ok" | "err" | "model";
  area: string;
  tool: string;
  label: string;
  more: number;
  ms?: number;
  ts?: number;
}

export interface Board {
  stations: Record<string, StationState>;
  route: RouteLeg[];
  agents: number;
  context?: number;
  model?: string;
  feed: FeedRow[];
  models: { name: string; n: number }[];
  last: number;
  errors: number;
  tools: number;
  lastArea?: string;
}

export const isPrompt = (s: Step): boolean => s.kind === "user" && !s.source && !s.sidechain;

export function shortModel(model: string): string {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(model);
  return m === null ? model : `${m[1]} ${m[2]}${m[3] !== undefined ? `.${m[3]}` : ""}`;
}

/** The station of a step, or undefined for steps the board does not show (thinking, notices, system text). */
export function stationOf(s: Step): string | undefined {
  if (s.kind === "tool") return s.area ?? "shell";
  if (isPrompt(s)) return "you";
  if (s.kind === "assistant") return "model";
  return undefined;
}

const station = (): StationState => ({ count: 0, running: 0, errors: 0 });

/** The board state at `now`. `live`: calls without a result are in flight (else they were cut off). */
export function boardOf(steps: Step[], now: number, live: boolean, infos: SubagentInfo[] = []): Board {
  const stations: Record<string, StationState> = Object.fromEntries(STATIONS.map((a) => [a, station()]));
  const st = (a: string): StationState => (stations[a] ??= station());
  const requests = new Set<string>();
  const models = new Map<string, number>();
  const ended = new Set(steps.flatMap((s) => (s.notice ? [s.notice.toolUseId] : [])));
  let agents = 0;
  let context: number | undefined;
  let model: string | undefined;
  let errors = 0;
  let tools = 0;
  for (const s of steps) {
    if (s.error) errors++;
    if (isPrompt(s)) {
      st("you").count++;
      for (const a of Object.keys(stations)) st(a).errors = 0;
      continue;
    }
    if (s.messageId && !s.sidechain && !requests.has(s.messageId)) {
      requests.add(s.messageId);
      st("model").count++;
      if (s.model && s.model !== "<synthetic>") models.set(s.model, (models.get(s.model) ?? 0) + 1);
    }
    if (!s.sidechain && s.contextPercent !== undefined) context = s.contextPercent;
    if (!s.sidechain && s.model && s.model !== "<synthetic>") model = s.model;
    if (s.kind !== "tool") continue;
    tools++;
    const x = st(s.area ?? "shell");
    x.count++;
    if (s.error) x.errors++;
    const background = !!s.subagent?.background && !!s.toolUseId && !ended.has(s.toolUseId);
    if (live && (s.pending || background)) {
      x.running++;
      if (s.ts !== undefined) x.since = Math.min(x.since ?? s.ts, s.ts);
      const runId = s.subagent?.workflow?.runId;
      if (s.subagent) agents += runId ? Math.max(1, infos.filter((a) => a.runId === runId && a.status === "running").length) : 1;
    }
  }
  const lastStep = [...steps].reverse().find((s) => stationOf(s) !== undefined);
  return {
    stations,
    route: routeOf(steps, now),
    agents,
    ...(context !== undefined ? { context } : {}),
    ...(model ? { model } : {}),
    feed: feedOf(steps, live),
    models: [...models].map(([name, n]) => ({ name: shortModel(name), n })),
    last: steps.length - 1,
    errors,
    tools,
    ...(lastStep ? { lastArea: stationOf(lastStep)! } : {}),
  };
}

/** The last legs of the main loop between stations, model steps left out, with their fade at `now`. */
export function routeOf(steps: Step[], now: number): RouteLeg[] {
  const stops: { area: string; ts: number; i: number }[] = [];
  steps.forEach((s, i) => {
    if (s.sidechain || s.ts === undefined) return;
    const area = stationOf(s);
    if (!area || area === "model") return;
    if (stops[stops.length - 1]?.area === area) stops[stops.length - 1] = { area, ts: s.ts, i };
    else stops.push({ area, ts: s.ts, i });
  });
  const legs: RouteLeg[] = [];
  for (let k = Math.max(1, stops.length - ROUTE_LEGS); k < stops.length; k++) {
    const a = stops[k - 1]!;
    const b = stops[k]!;
    const age = now - b.ts;
    const opacity = age <= ROUTE_HOLD_MS ? 1 : Math.max(0, 1 - (age - ROUTE_HOLD_MS) / ROUTE_FADE_MS);
    if (opacity > 0) legs.push({ from: a.area, to: b.area, ts: b.ts, opacity, key: b.i });
  }
  return legs;
}

const plainCall = (s: Step): boolean => s.kind === "tool" && !s.error && !s.pending && s.durationMs !== undefined;

/** Newest rows first: prompts, replies that changed model and tool calls; finished calls in a row in one area fold into one. */
export function feedOf(steps: Step[], live: boolean, max = FEED_ROWS): FeedRow[] {
  const shown: { i: number; s: Step; folded: number[]; ms?: number }[] = [];
  steps.forEach((s, i) => {
    if (!(s.kind === "tool" || isPrompt(s) || (s.kind === "assistant" && !!s.modelFrom))) return;
    const prev = shown[shown.length - 1];
    if (prev && plainCall(s) && plainCall(prev.s) && (prev.s.area ?? "shell") === (s.area ?? "shell") && !!prev.s.sidechain === !!s.sidechain) {
      const members = prev.folded.length ? prev.folded : [prev.i];
      shown[shown.length - 1] = { i, s, folded: [...members, i], ms: (prev.ms ?? prev.s.durationMs ?? 0) + (s.durationMs ?? 0) };
    } else shown.push({ i, s, folded: [] });
  });
  const rows: FeedRow[] = [];
  for (let k = shown.length - 1; k >= 0 && rows.length < max; k--) {
    const e = shown[k]!;
    const s = e.s;
    const model = s.kind === "assistant" && !!s.modelFrom;
    const status: FeedRow["status"] = model ? "model" : s.error ? "err" : s.pending && live ? "run" : "ok";
    const ms = e.folded.length ? e.ms : s.durationMs;
    rows.push({
      i: e.i,
      status,
      area: stationOf(s) ?? "model",
      tool: model ? "model" : (s.tool ?? s.kind),
      label: model ? `${shortModel(s.modelFrom!)} → ${shortModel(s.model ?? "")}` : s.label,
      more: e.folded.length ? e.folded.length - 1 : 0,
      ...(ms !== undefined ? { ms } : {}),
      ...(s.ts !== undefined ? { ts: s.ts } : {}),
    });
  }
  return rows;
}

export interface NocturneArea {
  id: string;
  name: string;
  icon: string;
  count: number;
  errors: number;
}
export interface NocturneLeg {
  from: string;
  to: string;
  n: number;
  age: number;
  last: boolean;
}

/** Areas with calls, in station order (others after). `names` gives their labels. */
export function areasOf(board: Board, names: (id: string) => string): NocturneArea[] {
  const ids = [...STATIONS.filter((a) => (board.stations[a]?.count ?? 0) > 0), ...Object.keys(board.stations).filter((a) => !(STATIONS as readonly string[]).includes(a) && board.stations[a]!.count > 0)];
  return ids.map((id) => ({ id, name: names(id), icon: ICONS[id] ?? "info", count: board.stations[id]!.count, errors: board.stations[id]!.errors }));
}

/** Route legs merged per pair of areas (times taken, freshest age), the newest leg flagged. */
export function legsOf(route: RouteLeg[]): NocturneLeg[] {
  const map = new Map<string, NocturneLeg>();
  route.forEach((l, k) => {
    const key = `${l.from}>${l.to}`;
    const cur = map.get(key) ?? { from: l.from, to: l.to, n: 0, age: 0, last: false };
    cur.n++;
    cur.age = Math.max(cur.age, l.opacity);
    if (k === route.length - 1) cur.last = true;
    map.set(key, cur);
  });
  return [...map.values()];
}

/** Steps added since `prevCount` that deserve a pulse: [area, error]. Subagent steps pulse on the agents station. */
export function freshPulses(steps: Step[], prevCount: number): { area: string; error: boolean }[] {
  const out: { area: string; error: boolean }[] = [];
  for (const s of steps.slice(Math.min(prevCount, steps.length))) {
    const a = stationOf(s);
    if (!a) continue;
    out.push({ area: s.sidechain ? "agents" : a, error: !!s.error });
  }
  return out.slice(-6);
}

/** Per-session summary for the comparison. */
export interface Summary {
  steps: number;
  tools: number;
  errors: number;
  context: number;
  minutes: number;
  areas: Record<string, number>;
  last: string[];
}

export function summaryOf(steps: Step[]): Summary {
  const board = boardOf(steps, 0, false);
  const ts = steps.map((s) => s.ts).filter((t): t is number => t !== undefined);
  const minutes = ts.length ? Math.max(1, Math.round((Math.max(...ts) - Math.min(...ts)) / 60_000)) : 0;
  const areas: Record<string, number> = {};
  for (const [a, v] of Object.entries(board.stations)) if (v.count > 0) areas[a] = v.count;
  return {
    steps: steps.length,
    tools: board.tools,
    errors: board.errors,
    context: Math.round(board.context ?? 0),
    minutes,
    areas,
    last: steps
      .filter((s) => s.kind !== "thinking")
      .slice(-5)
      .reverse()
      .map((s) => `${s.tool ?? s.kind} ${s.label}`.slice(0, 40)),
  };
}
