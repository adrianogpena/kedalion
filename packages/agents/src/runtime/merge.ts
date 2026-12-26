import { mapRawStatus } from "../state/pid-files";
import type { SessionUserStore } from "../state/session-user";
import { isCleanExit, type StatusTracker } from "../state/status";
import { contextPercentOf, contextWindowOf } from "../transcript/tally";
import { matchProject, pickListed } from "../transcript/discovery";
import type { AgentSessionView, AgentStatus, Latest, LaunchRow, PidEntry, SessionRow } from "../types";

/** A `session` cache row plus the last-context figure of its tally. */
export type CacheRow = SessionRow & { lastContext?: number };

export interface ExitInfo {
  code: number | null;
  userStopped: boolean;
}

export interface MergeInput {
  now: number;
  activeAccount: string;
  defaultAccount: string;
  cache: readonly CacheRow[];
  sessionUser: Pick<SessionUserStore, "get">;
  /** Launches without `ended_at`. */
  liveLaunches: readonly LaunchRow[];
  /** All launch rows, for `orphaned`. */
  allLaunches: readonly LaunchRow[];
  pidLive: readonly PidEntry[];
  pidStale: readonly PidEntry[];
  ptyAlive(launchId: string): boolean;
  /** Exit of a launch's pty by session id; an entry is dropped here once the session runs again. */
  exits: Map<string, ExitInfo>;
  screenErrors: ReadonlyMap<string, string>;
  /** Latest statusline record by Claude session id. */
  latest: ReadonlyMap<string, Latest>;
  accountLatest(account: string): Latest | undefined;
  /** Startup context percent of the account's most recent session that made a request (first turn); undefined when none. */
  accountStartup?(account: string): number | undefined;
  /** Window size behind `accountStartup`'s percent; undefined when unknown. */
  accountStartupWindow?(account: string): number | undefined;
  /** Context window size of a model id as the statusline last reported it. */
  windowOf?(model: string): number | undefined;
  /** Tail facts posted by the Worker, by session id. */
  facts: ReadonlyMap<string, { agentsPending: boolean }>;
  projects: readonly { key: string; name: string }[];
  tracker: StatusTracker;
  /** Ids moved to the trash whose cache row the Worker has not dropped yet. */
  hidden: ReadonlySet<string>;
}

export interface MergedMeta {
  account: string;
  path: string | null;
  external: boolean;
  hanging: boolean;
  projectName: string;
}

export interface Merged {
  rows: AgentSessionView[];
  meta: Map<string, MergedMeta>;
}

const collapse = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** The transcript merge of agents.md § Refresh loop: cache rows, user state, launches, pid entries and status into `agents.sessions` rows. */
export function mergeSessions(input: MergeInput): Merged {
  const { now } = input;
  const listed = pickListed(
    input.cache.filter((r) => !input.hidden.has(r.id)),
    { active: input.activeAccount, default: input.defaultAccount },
  );

  const launchOf = new Map<string, LaunchRow>();
  for (const l of input.liveLaunches) {
    if (l.claudeSessionId === "") continue;
    const cur = launchOf.get(l.claudeSessionId);
    if (!cur || l.startedAt >= cur.startedAt) launchOf.set(l.claudeSessionId, l);
  }
  const entryOf = new Map<string, PidEntry>();
  for (const e of input.pidLive) if (!entryOf.has(e.sessionId)) entryOf.set(e.sessionId, e);

  const hangingOf = new Map<string, PidEntry>();
  for (const e of input.pidStale) {
    if (entryOf.has(e.sessionId)) continue;
    const l = launchOf.get(e.sessionId);
    if (l && input.ptyAlive(l.id)) continue;
    if (!hangingOf.has(e.sessionId)) hangingOf.set(e.sessionId, e);
  }

  const ids = new Set<string>(listed.keys());
  for (const id of launchOf.keys()) ids.add(id);
  for (const id of entryOf.keys()) ids.add(id);
  for (const id of hangingOf.keys()) ids.add(id);
  for (const [id, x] of input.exits) if (!isCleanExit(x.code, x.userStopped)) ids.add(id);
  for (const id of input.hidden) ids.delete(id);

  const rows: AgentSessionView[] = [];
  const meta = new Map<string, MergedMeta>();
  for (const id of ids) {
    const row = listed.get(id);
    const launch = launchOf.get(id);
    const entry = entryOf.get(id);
    const stale = hangingOf.get(id);
    const su = input.sessionUser.get(id);
    const cwd = row?.cwd ?? launch?.cwd ?? entry?.cwd ?? stale?.cwd ?? su?.snapshot?.cwd ?? null;
    const projectKey = cwd ? matchProject(cwd, input.projects.map((p) => ({ path: p.key }))) : null;
    if (projectKey === null) continue;
    const project = input.projects.find((p) => p.key === projectKey);

    const ptyAlive = launch !== undefined && input.ptyAlive(launch.id);
    const live = entry !== undefined || ptyAlive;
    if (live) input.exits.delete(id);
    const exit = input.exits.get(id);
    const pidStatus = entry ? mapRawStatus(entry.rawStatus) : undefined;
    const raw: AgentStatus = pidStatus ? pidStatus.status : ptyAlive && launch?.pid === null ? "starting" : "idle";
    const pending = input.facts.get(id)?.agentsPending ?? (row?.agentsPending ?? 0) > 0;
    const status = input.tracker.evaluate(
      id,
      {
        raw,
        live,
        exitCode: exit?.code,
        userStopped: exit?.userStopped,
        screenError: input.screenErrors.get(id) ?? null,
        agentsPending: pending,
      },
      now,
    );
    const updatedAt = row?.mtime ?? launch?.startedAt ?? now;
    const latest = input.latest.get(id);
    const account = row?.account ?? launch?.account ?? entry?.account ?? stale?.account ?? "";
    const startup = latest?.startupContextPercent ?? (row ? null : (input.accountLatest(account)?.startupContextPercent ?? input.accountStartup?.(account) ?? null));
    const model = latest?.model ?? row?.model ?? null;
    const contextPercent = latest?.contextPercent ?? (row?.lastContext ? contextPercentOf(row.model, row.lastContext, row.model ? input.windowOf?.(row.model) : undefined) : null);
    const startupWindow = !model && startup !== null ? (latest?.contextWindow ?? input.accountLatest(account)?.contextWindow ?? input.accountStartupWindow?.(account) ?? null) : null;
    const contextWindow = model && /^claude-/i.test(model) ? (latest?.contextWindow ?? contextWindowOf(model, row?.lastContext ?? 0, input.windowOf?.(model))) : startupWindow;
    const title = row?.title ?? su?.snapshot?.title ?? null;
    const firstPrompt = row?.firstPrompt ?? su?.snapshot?.firstPrompt ?? null;
    const shown = title ?? (firstPrompt ? collapse(firstPrompt, 80) : "");
    const displayName = su?.name || shown || id;
    const external = entry !== undefined && launch === undefined;
    const orphaned = external && input.allLaunches.some((l) => l.claudeSessionId === id && l.endReason === "crash");
    const hanging = stale !== undefined;

    rows.push({
      id,
      account,
      project: projectKey,
      cwd,
      gitBranch: row?.gitBranch ?? null,
      name: su?.name ?? null,
      title,
      firstPrompt,
      hasTranscript: row !== undefined,
      displayName,
      updatedAt,
      pinned: su?.pinned ?? null,
      archived: su?.archived === 1,
      status,
      statusSince: input.tracker.since(id, status, updatedAt),
      lifecycle: exit ? "exited" : raw === "starting" ? "starting" : null,
      exitCode: exit ? exit.code : null,
      live,
      external,
      hanging,
      foreign: account !== "" && account !== input.activeAccount,
      orphaned,
      shellOnly: pidStatus?.shellOnly ?? false,
      agentsOnly: pending && raw === "idle" && live,
      errorMessage: input.screenErrors.get(id) ?? null,
      contextPercent,
      contextWindow,
      startupContextPercent: startup,
      model,
      effort: latest?.effort ?? null,
      version: latest?.version ?? null,
      launchId: launch?.id ?? null,
      cacheState: row?.cacheState ?? null,
    });
    meta.set(id, { account, path: row?.path ?? null, external, hanging, projectName: project?.name ?? "" });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  input.tracker.prune(new Set(rows.map((r) => r.id)));
  return { rows, meta };
}
