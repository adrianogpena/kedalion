import { ticketPatternField } from "../base/config";
import type { DashboardSource, PanelField, PanelKind, SourceCtx } from "../types";
import {
  buildDays, collapseCopilotWorktree, IDLE_MINUTES, isTracked, keyPrefix, knownPrefixes, makeTicketFinder,
  minuteRange, resolveSlots, splitRoots, toTable, weekBounds, type Commit, type ImportSlot, type ScanSlot, type TimesheetTable,
} from "./analysis";

export type IndexerState = "ok" | "indexing" | "down";

let getState: () => IndexerState = () => "ok";

/** P3 wires it to the agents indexer; "ok" until then. */
export function setIndexerState(get: () => IndexerState): void {
  getState = get;
}

export interface TimesheetConfig {
  roots: string;
  ticketPattern: string;
  includeCopilot: boolean;
  includeGit: boolean;
  gitEmail: string;
  idleMinutes: number;
}

export interface TimesheetData extends TimesheetTable {
  state: IndexerState;
  noRoots: boolean;
  week: { days: string[] };
}

export const timesheetFields = (): readonly PanelField[] => [
  { key: "roots", type: "text", default: "" },
  ticketPatternField(),
  { key: "includeCopilot", type: "boolean", default: true },
  { key: "includeGit", type: "boolean", default: true },
  { key: "gitEmail", type: "string", default: "", maxLength: 200 },
  { key: "idleMinutes", type: "number", default: IDLE_MINUTES, min: 1, max: 240, integer: true },
];

interface DbRow {
  file: string;
  source: string;
  ts_minute: number;
  ticket: string;
  minutes: number | null;
  session_path: string | null;
  cwd: string | null;
  custom_title: string | null;
  ai_title: string | null;
  prompt_keys: string | null;
}

const SQL = `SELECT s.file, s.source, s.ts_minute, s.ticket, s.minutes, s.session_path, x.cwd, x.custom_title, x.ai_title, x.prompt_keys
FROM timesheet_slot s
LEFT JOIN (SELECT path, MAX(cwd) AS cwd, MAX(custom_title) AS custom_title, MAX(ai_title) AS ai_title, MAX(prompt_keys) AS prompt_keys FROM session GROUP BY path) x
  ON x.path = s.session_path
WHERE s.ts_minute >= ? AND s.ts_minute < ?`;

function prompts(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function readRows(ctx: SourceCtx, from: number, to: number): DbRow[] {
  try {
    return ctx.db.all<DbRow>(SQL, [from, to]);
  } catch {
    return [];
  }
}

/** The keys and prefixes of the `ticket-keys` source; [] on a throw or no answer. */
function boardPrefixes(ctx: SourceCtx): string[] {
  let data: unknown;
  try {
    const off = ctx.subscribe("ticket-keys:-", (d) => void (data = d));
    off();
  } catch {
    return [];
  }
  const obj = (Array.isArray(data) ? (data[0] as { data?: unknown } | undefined)?.data : data) as { keys?: unknown; prefixes?: unknown } | undefined;
  const out: string[] = [];
  if (Array.isArray(obj?.prefixes)) for (const p of obj.prefixes) if (typeof p === "string") out.push(p.toUpperCase());
  if (Array.isArray(obj?.keys)) for (const k of obj.keys) if (typeof k === "string" && k.includes("-")) out.push(keyPrefix(k).toUpperCase());
  return out;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function git(ctx: SourceCtx, args: string[], timeout: number): Promise<string | null> {
  try {
    const r = await ctx.run("git", args, { timeout, signal: ctx.signal });
    return r.code === 0 ? r.stdout : null;
  } catch {
    return null;
  }
}

async function collectCommits(ctx: SourceCtx, cwds: readonly string[], gitEmail: string, days: readonly string[]): Promise<Commit[]> {
  const find = (cwd: string) => git(ctx, ["-C", cwd, "rev-parse", "--show-toplevel"], 15000);
  const repos = new Set<string>();
  for (const out of await Promise.all(cwds.map(find))) {
    const top = out?.trim();
    if (top) repos.add(top);
  }
  const configured = gitEmail.split(/[,\s]+/).filter(Boolean);
  const since = `--since=${days[0]} 00:00`;
  const until = `--until=${days[days.length - 1]} 23:59`;
  const perRepo = await Promise.all(
    [...repos].map(async (repo) => {
      const emails = configured.length ? configured : [(await git(ctx, ["-C", repo, "config", "user.email"], 5000))?.trim() ?? ""].filter(Boolean);
      if (!emails.length) return [] as { day: string; subject: string }[];
      const out = await git(
        ctx,
        ["-C", repo, "log", "--all", ...emails.map((e) => `--author=${escapeRegex(e)}`), since, until, "--pretty=format:%ad|%s", "--date=format-local:%Y-%m-%d"],
        15000,
      );
      const list: { day: string; subject: string }[] = [];
      for (const line of (out ?? "").split(/\r?\n/)) {
        const i = line.indexOf("|");
        if (i > 0) list.push({ day: line.slice(0, i), subject: line.slice(i + 1) });
      }
      return list;
    }),
  );
  return perRepo.flat().filter((c) => days.includes(c.day)).map((c) => ({ day: c.day, ticket: c.subject as string | null }));
}

export async function computeTimesheet(config: TimesheetConfig, ctx: SourceCtx): Promise<TimesheetData> {
  const { days } = weekBounds(new Date(ctx.now()));
  const base = { state: getState(), week: { days } };
  const roots = splitRoots(config.roots);
  if (!roots.length) return { ...base, noRoots: true, ...toTable({}, days) };
  const { from, to } = minuteRange(days);
  const find = makeTicketFinder(config.ticketPattern);

  const slots: ScanSlot[] = [];
  const imports: ImportSlot[] = [];
  for (const r of readRows(ctx, from, to)) {
    if (r.source === "import") {
      imports.push({ minute: r.ts_minute, ticket: r.ticket, minutes: r.minutes ?? 0 });
      continue;
    }
    if (r.source === "copilot" && !config.includeCopilot) continue;
    if (!r.cwd || !isTracked(r.cwd, roots)) continue;
    slots.push({ minute: r.ts_minute, text: r.ticket, group: r.session_path ?? r.file, cwd: r.cwd, customTitle: r.custom_title, aiTitle: r.ai_title, prompts: prompts(r.prompt_keys) });
  }

  let commits: Commit[] = [];
  if (config.includeGit && slots.length) {
    const cwds = [...new Set(slots.map((s) => collapseCopilotWorktree(s.cwd as string)))];
    const raw = await collectCommits(ctx, cwds, config.gitEmail, days);
    commits = raw.map((c) => ({ day: c.day, ticket: find(c.ticket) }));
  }
  const known = knownPrefixes(slots, commits, find, boardPrefixes(ctx));
  const recs = resolveSlots(slots, known, find);
  const table = toTable(buildDays(recs, imports, commits, days, config.idleMinutes), days);
  return { ...base, noRoots: false, ...table };
}

async function gitEmail(_payload: unknown, _config: unknown, ctx: SourceCtx): Promise<string> {
  return ((await git(ctx, ["config", "--global", "--get", "user.email"], 5000)) ?? "").trim();
}

export function timesheetSources(): DashboardSource[] {
  const timesheet: DashboardSource<TimesheetConfig, TimesheetData> = {
    id: "timesheet",
    fields: timesheetFields(),
    ttl: 15 * 60_000,
    fetch: (config, ctx) => computeTimesheet(config, ctx),
  };
  return [timesheet, { id: "git-email", fields: [], actions: { "git-email": gitEmail } }];
}

export function timesheetKinds(): PanelKind[] {
  return [
    {
      id: "timesheet",
      category: "timesheet",
      size: { w: 10, h: 12, minW: 2, minH: 6 },
      fields: timesheetFields(),
      source: "timesheet",
      allowMultiple: false,
    },
  ];
}
