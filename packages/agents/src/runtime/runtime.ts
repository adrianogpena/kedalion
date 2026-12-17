import { existsSync, rmSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { AppError, topicName, type TopicDef } from "@kedalion/contract";
import type { ModuleContext } from "@kedalion/core";
import { getGit } from "@kedalion/git";
import { killTree, processAlive, processStartTime } from "@kedalion/platform/process";
import { terminalHolder, type Sessions } from "@kedalion/terminal";
import type { SessionInfo } from "@kedalion/terminal";
import { createAccountAdmin } from "../accounts/admin";
import { createAccountPrefsStore } from "../accounts/prefs";
import { createAccountRegistry, normDir, resolveActiveAccount } from "../accounts/registry";
import { createIndexer, type Indexer } from "../indexer/controller";
import { createIndexWatch, createFoldedRunner, type IndexWatch, type IndexWatchDeps } from "../indexer/watch";
import { createClaudeCommand, type ClaudeCommand } from "../launch/claude-command";
import { createHooks, type HookSpawn } from "../launch/hooks";
import { CLAUDE_LAUNCHER_KIND, createClaudeLauncher, createPendingLaunches } from "../launch/launcher";
import { CLAUDE_NOT_FOUND, createLaunchPreparer } from "../launch/prepare";
import { agentsSettings, resolveThresholds } from "../routes/settings";
import { agentsTopics } from "../routes/topics";
import { MODEL_WINDOW_DDL } from "../state/migration";
import { createLaunchStore } from "../state/launches";
import { createLifecycle } from "../state/lifecycle";
import { scanPidFiles, type PidDeps } from "../state/pid-files";
import { detectScreenError } from "../state/screen-errors";
import { createSessionUserStore } from "../state/session-user";
import { createStatusTracker } from "../state/status";
import { createStatuslineInstaller } from "../ext/g10";
import { createTailer, type Tailer } from "../transcript/tail";
import { contextPercentOf, contextWindowOf } from "../transcript/tally";
import { lastResponse } from "../transcript/last-response";
import { createTraceParser, createTraceCache, readTraceFull, subagentFile, subagentsOf, type CostOf, shotUrlOf } from "../ext/g7";
import { createAgentsProjects, projectKeyOfPath } from "../tree/projects";
import { listSkillsPage } from "../tree/skills";
import { searchSessions } from "../tree/search";
import { createTreeStore } from "../tree/store";
import { createTrash } from "../tree/trash";
import type { AgentSessionView, Latest, LaunchRow, PidEntry, UsageSnapshot, WorkerToMain } from "../types";
import { createBudgetStore, detectPlanKind, effectivePlanKind } from "../usage/budgets";
import { dayOf } from "../usage/dates";
import { cost } from "../usage/pricing";
import { buildUsage } from "../usage/usage-object";
import { createLiveLimits } from "../usage/live-limits";
import type { AgentsService } from "../ext/g15";
import { fileStatus } from "./file-status";
import { createFxSync } from "./fx";
import { createGitPoll } from "./git-poll";
import { mergeSessions, type CacheRow, type ExitInfo, type MergedMeta } from "./merge";
import { createTransitions, lastSegment, sessionLink, statusToast } from "./notify";
import { setAgentsSnapshot } from "./snapshot-host";
import { realTimers, type Timers } from "./timers";

export interface AgentsRuntime {
  service: AgentsService;
  refresh(reason: string): Promise<void>;
  quitGuard(): string | undefined;
  stop(): Promise<void>;
  /** Crash restore of Kedalion-launched sessions (lifecycle.md startup step 14). */
  restore(): Promise<void>;
  /** `onQuit`: ends the open launches with reason `quit` (pty exits that follow end nothing). */
  quit(): void;
  /** The terminal launcher entry of kind `claude`, bound to this runtime. */
  launcher: ReturnType<typeof createClaudeLauncher>;
  /** Last published payload per topic (`undefined` before the first publish); compose.ts sends it as a subscriber's first frame. */
  snapshot: {
    sessions(): AgentSessionView[] | undefined;
    status(): Record<string, string> | undefined;
    usage(): unknown;
    git(): unknown;
    accountPrefs(): unknown;
  };
}

/** Fakes and overrides; production passes none. */
export interface AgentsRuntimeOptions {
  /** The OS home that holds `.claude*` (default `os.homedir()`). */
  userHome?: string;
  indexer?: Indexer;
  dbFile?: string;
  sessions?: () => Sessions | undefined;
  /** Screen lines of a terminal session, for the screen errors (no accessor exists in the terminal package yet). */
  screenLines?: (terminalId: string) => string[] | undefined;
  git?: { status(opts: { cwd: string; light?: boolean }): Promise<any> };
  subscriberCount?: (topic: string) => number;
  timers?: Timers;
  now?: () => number;
  /** Fetch for the live limits poll (default global `fetch`). */
  fetch?: typeof fetch;
  /** Live limits poll interval in ms (default 75 000, never under 60 000). */
  liveLimitsMs?: number;
  pids?: PidDeps;
  claudeCommand?: ClaudeCommand;
  watch?: IndexWatchDeps["watch"];
  setTimer?: IndexWatchDeps["setTimer"];
  register?: boolean;
  execPath?: string;
  newId?: () => string;
  mcpConfig?: () => string | readonly string[] | undefined;
  mcpToken?: () => string | undefined;
  hookSpawn?: HookSpawn;
  isApproved?: (key: string) => boolean;
  killTree?: (pid: number) => void;
  sleep?: (ms: number) => Promise<void>;
  env?: () => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

interface Cfg {
  agents: {
    softCap: number;
    trashRetentionDays: number;
    autoSettle: boolean;
    gitStatus: boolean;
    notifyNeedsYou: boolean;
    notifyDone: boolean;
    notifyError: boolean;
    claudeCommand: string;
    claudeArgs: string[];
    hooks: { onRunning: string; onWaiting: string; onDone: string; onError: string };
    accounts: { activeAccount: string; shareProjects: boolean };
  };
  usage: {
    currency: string;
    fallbackRate: number | null;
    context: { warn: number; crit: number };
    fiveHour: { warn: number; crit: number };
    sevenDay: { warn: number; crit: number };
  };
}

const NINETY_DAYS_MS = 90 * 24 * 3600 * 1000;
const FLUSH_WAIT_MS = 1000;
const SESSION_ID = /^[\w][\w.-]*$/;

interface DbSession {
  id: string;
  account: string;
  path: string;
  size: number;
  mtime: number;
  offset: number;
  title: string | null;
  custom_title: string | null;
  ai_title: string | null;
  first_prompt: string | null;
  prompt_keys: string | null;
  cwd: string | null;
  git_branch: string | null;
  project: string | null;
  model: string | null;
  tokens: string | null;
  agents_pending: number | null;
  cache_state: string | null;
}

function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const input = (v: unknown): Record<string, any> => (isRecord(v) ? (v as Record<string, any>) : {});

export async function createAgentsRuntime(mctx: ModuleContext, opts: AgentsRuntimeOptions = {}): Promise<AgentsRuntime> {
  const { db } = mctx;
  const now = opts.now ?? Date.now;
  const timers = opts.timers ?? realTimers;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pidDeps: PidDeps = opts.pids ?? { processAlive, processStartTime };
  const kill = opts.killTree ?? killTree;

  const log = (level: "warn" | "error" | "info", message: string) => mctx.log[level](message);

  // settings
  const shape = agentsSettings();
  const schema = z.object({ agents: shape.agents!.prefault({}), usage: shape.usage!.prefault({}) });
  const defaults = schema.parse({}) as unknown as Cfg;
  const settings = (): Cfg => {
    const r = schema.safeParse(mctx.config.get());
    return (r.success ? r.data : defaults) as unknown as Cfg;
  };

  const PROMPT_KEY = "agents.statuslinePrompt";
  const statuslineAnswer = (): "yes" | "no" | undefined => {
    const a = mctx.ctx.stores.uiState.get(PROMPT_KEY).value?.answer;
    return a === "yes" || a === "no" ? a : undefined;
  };
  const answerStatuslinePrompt = (answer: "yes" | "no"): void => mctx.ctx.stores.uiState.put(PROMPT_KEY, { answer });

  // stores
  const registry = createAccountRegistry(opts.userHome ?? homedir());
  const sessionUser = createSessionUserStore(db);
  const launches = createLaunchStore(db);
  const lifecycle = createLifecycle({ launches, now });
  const tracker = createStatusTracker({ sessionUser, now });
  const budgets = createBudgetStore(db, { now });
  const trash = createTrash({ db, home: mctx.home, now });
  const treeStore = createTreeStore({ db, uiState: mctx.ctx.stores.uiState });
  const agentsProjects = createAgentsProjects({
    db,
    coreProjects: async () => (await mctx.ctx.stores.projects.list()).map((p) => ({ name: p.name, path: p.path })),
  });
  let lastAccounts = registry.list();
  const prefs = createAccountPrefsStore(db, () => registry.list().map((a) => a.id));
  const accountDirOf = (id: string) => registry.list().find((a) => a.id === id)?.dir;

  mctx.fill({
    stores: {
      launches: {
        cwdOf: (launchId: string) => launches.get(launchId)?.cwd,
        titleOf: (launchId: string) => {
          const session = launches.get(launchId)?.claudeSessionId;
          return lastRows.find((r) => r.id === session)?.displayName;
        },
      },
    },
  });

  // crash leftovers: open launches of the previous run are ended (`crash`) and kept for `restore`
  const crashed: LaunchRow[] = launches.list().filter((l) => l.endedAt === null);
  for (const l of crashed) launches.end(l.id, "crash", now());

  // runtime state
  const exits = new Map<string, ExitInfo>();
  const stopping = new Set<string>();
  const latest = new Map<string, Latest>();
  const facts = new Map<string, { agentsPending: boolean }>();
  const hidden = new Set<string>();
  const held = new Set<string>();
  const transitions = createTransitions();
  let cacheRows: CacheRow[] | null = null;
  let lastRows: AgentSessionView[] = [];
  let lastMeta = new Map<string, MergedMeta>();
  let lastShape: string | null = null;
  let lastStatuses = "";
  let lastPid: { live: PidEntry[]; stale: PidEntry[] } = { live: [], stale: [] };
  let alivePty = new Set<string>();
  let shownId: string | null = null;
  let quitting = false;
  let stopped = false;
  let workerReady = false;
  let initKey = "";
  let unbindExit: (() => void) | undefined;
  let maintenanceDay = dayOf(now());

  const sessions = (): Sessions | undefined => (opts.sessions ? opts.sessions() : terminalHolder.ready ? terminalHolder.get().sessions : undefined);
  const subscribers = (topic: string): number => {
    if (opts.subscriberCount) return opts.subscriberCount(topic);
    const fn = (mctx.topics as { subscriberCount?: (t: string) => number }).subscriberCount;
    return fn ? fn.call(mctx.topics, topic) : 0;
  };
  const isApproved = (key: string): boolean => (opts.isApproved ? opts.isApproved(key) : mctx.ctx.approvals.isApproved(key));

  const notifyAgents = (title: string, body: string, extra: { force?: boolean; url?: string } = {}) => {
    try {
      mctx.ctx.notifications.notify("agents", { title, body, ...extra });
    } catch (e) {
      log("warn", `toast failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const lastPublished = new Map<string, unknown>();
  const publish = (name: string, data: unknown) => {
    lastPublished.set(name, data);
    mctx.topics.publish(name, data);
  };
  const snapshot: AgentsRuntime["snapshot"] = {
    sessions: () => lastPublished.get("agents.sessions") as AgentSessionView[] | undefined,
    status: () => (lastPublished.has("agents.sessions") ? Object.fromEntries(lastRows.map((r) => [r.id, r.status])) : undefined),
    usage: () => lastPublished.get("agents.usage"),
    git: () => lastPublished.get("agents.git"),
    accountPrefs: () => lastPublished.get("agents.accountPrefs") ?? (prefs ? prefs.get() : undefined),
  };
  setAgentsSnapshot(snapshot);

  // launch pieces
  const command =
    opts.claudeCommand ??
    createClaudeCommand({
      settings: () => ({ claudeCommand: settings().agents.claudeCommand, claudeArgs: settings().agents.claudeArgs }),
      isApproved,
      platform: opts.platform,
    });
  const pending = createPendingLaunches();
  const launcher = createClaudeLauncher({
    accounts: () => lastAccounts,
    command,
    mcpConfig: () => opts.mcpConfig?.(),
    mcpToken: () => opts.mcpToken?.(),
    pending,
    launches,
    now,
    env: opts.env,
  });
  const cacheList = (): CacheRow[] => (cacheRows ??= loadCache());
  const hasTranscript = (_account: string, id: string): boolean => cacheList().some((r) => r.id === id && existsSync(r.path));
  const liveClaudeIds = (): SessionInfo[] => sessions()?.list().filter((s) => s.launcher === CLAUDE_LAUNCHER_KIND && s.exited === undefined) ?? [];
  const preparer = createLaunchPreparer({
    accounts: () => registry.list(),
    pending,
    command,
    hasTranscript,
    sessionCwd: (id) => cacheList().find((r) => r.id === id)?.cwd ?? lastRows.find((r) => r.id === id)?.cwd ?? undefined,
    liveClaudeCount: () => liveClaudeIds().length,
    softCap: () => settings().agents.softCap,
    newId,
  });
  const hooks = createHooks({
    hooks: () => settings().agents.hooks,
    isApproved,
    notify: (t) => notifyAgents(t.title, t.body, { force: true }),
    env: opts.env,
    spawn: opts.hookSpawn,
    platform: opts.platform,
  });

  function loadCache(): CacheRow[] {
    return db.all<DbSession>("SELECT * FROM session WHERE account != 'copilot'").map((r) => {
      const tally = parseJson<{ lastContext?: number }>(r.tokens);
      return {
        id: r.id,
        account: r.account,
        path: r.path,
        size: r.size,
        mtime: r.mtime,
        offset: r.offset,
        title: r.title,
        customTitle: r.custom_title,
        aiTitle: r.ai_title,
        firstPrompt: r.first_prompt,
        promptKeys: parseJson<string[]>(r.prompt_keys) ?? [],
        cwd: r.cwd,
        gitBranch: r.git_branch,
        project: r.project,
        model: r.model,
        tokens: null,
        agentsPending: r.agents_pending,
        cacheState: parseJson(r.cache_state),
        lastContext: tally?.lastContext,
      };
    });
  }

  // usage
  const costOf: CostOf = (model, t) => cost(model, t, dayOf(now()));

  const windows = new Map<string, number>();
  const loadWindows = (): void => {
    db.exec(MODEL_WINDOW_DDL);
    for (const r of db.all<{ model: string; size: number }>("SELECT model, size FROM model_window")) windows.set(r.model, r.size);
  };
  loadWindows();
  const windowOf = (model: string): number | undefined => windows.get(model);
  const startupCache = new Map<string, { at: number; value: number | undefined; window: number | undefined }>();
  const accountStartupEntry = (account: string): { value: number | undefined; window: number | undefined } => {
    const hit = startupCache.get(account);
    if (hit && now() - hit.at < 60_000) return hit;
    const last = db.get<{ session: string }>("SELECT session FROM usage_message WHERE account = ? ORDER BY ts DESC LIMIT 1", [account]);
    const first = last
      ? db.get<{ model: string | null; used: number }>(
          "SELECT model, input + cache_write_5m + cache_write_1h + cache_read AS used FROM usage_message WHERE account = ? AND session = ? ORDER BY ts ASC LIMIT 1",
          [account, last.session],
        )
      : undefined;
    const value = first ? (contextPercentOf(first.model, first.used, first.model ? windowOf(first.model) : undefined) ?? undefined) : undefined;
    const window = first?.model && /^claude-/i.test(first.model) ? contextWindowOf(first.model, first.used, windowOf(first.model)) : undefined;
    const entry = { at: now(), value, window };
    startupCache.set(account, entry);
    return entry;
  };
  const accountStartup = (account: string): number | undefined => accountStartupEntry(account).value;
  const accountStartupWindow = (account: string): number | undefined => accountStartupEntry(account).window;
  let usageTimer: unknown;
  const usageSnapshot = (): UsageSnapshot => {
    const c = settings();
    const accts = registry.list();
    const prefMap = prefs.get();
    const planKinds: UsageSnapshot["planKinds"] = {};
    for (const a of accts) planKinds[a.id] = effectivePlanKind(prefMap[a.id]?.planKind, detectPlanKind(a.dir));
    return {
      thresholds: {
        context: resolveThresholds("context", c.usage.context),
        fiveHour: resolveThresholds("fiveHour", c.usage.fiveHour),
        sevenDay: resolveThresholds("sevenDay", c.usage.sevenDay),
      },
      currency: c.usage.currency,
      fallbackRate: c.usage.fallbackRate,
      budgets: db.all("SELECT * FROM budget ORDER BY rowid"),
      calibrations: db.all("SELECT * FROM calibration"),
      otherUsage: db.all("SELECT * FROM other_usage"),
      planKinds,
      accounts: accts.map((a) => ({ id: a.id, label: a.label, email: a.email })),
    };
  };
  const publishUsage = () => {
    usageTimer = undefined;
    try {
      const snap = usageSnapshot();
      const detected: Record<string, "subscription" | "budget" | undefined> = {};
      for (const a of registry.list()) detected[a.id] = detectPlanKind(a.dir);
      publish("agents.usage", buildUsage(db, { snap, latest, now: now(), projectKeys: agentsProjects.list().map((p) => p.key), detectedPlanKinds: detected }));
    } catch (e) {
      log("warn", `usage failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const scheduleUsage = () => {
    if (stopped || usageTimer !== undefined) return;
    usageTimer = timers.setTimeout(publishUsage, 1000);
  };
  const postSnapshot = () => {
    indexer.post({ type: "snapshot", snapshot: usageSnapshot() });
    scheduleUsage();
  };
  const accountLatest = (account: string): Latest | undefined => {
    let best: Latest | undefined;
    for (const x of latest.values()) if (x.account === account && x.startupContextPercent !== null && (!best || x.ts > best.ts)) best = x;
    return best;
  };

  // fx
  const fx = createFxSync({
    db,
    subscribe: (topic, listener) => mctx.ctx.subscribe(topic, listener),
    currencies: () => [
      settings().usage.currency,
      ...db.all<{ currency: string }>("SELECT currency FROM budget").map((r) => r.currency),
      ...db.all<{ currency: string }>("SELECT currency FROM other_usage").map((r) => r.currency),
    ],
    now,
    onRate: scheduleUsage,
  });

  // git poll
  const git = createGitPoll({
    status: (o) => (opts.git ?? (getGit() as unknown as { status(o: object): Promise<any> })).status(o),
    publish: (payload) => publish("agents.git", payload),
    enabled: () => settings().agents.gitStatus,
    timers,
  });

  // statusline
  const installer = createStatuslineInstaller({
    home: mctx.home,
    accountDir: accountDirOf,
    execPath: opts.execPath ?? process.execPath,
    register: opts.register,
    platform: opts.platform,
  });

  // indexer
  const indexer =
    opts.indexer ??
    createIndexer({
      onDown: () => notifyAgents("Indexing stopped", "Usage, limits and timesheet no longer update. Restart Kedalion.", { force: true }),
    });
  const liveLimits = createLiveLimits({
    accounts: () => registry.list().map((a) => ({ id: a.id, dir: a.dir, email: a.email })),
    usageDir: () => join(mctx.home, "agents", "usage"),
    post: (msg) => indexer.post(msg),
    fetch: opts.fetch,
    now,
    timers,
    intervalMs: opts.liveLimitsMs,
    log: (m) => log("warn", m),
  });
  const accountsKey = (list: { id: string; dir: string }[]) => list.map((a) => `${a.id}\0${a.dir}`).join("\n");
  const startIndexer = (list = lastAccounts) => {
    initKey = accountsKey(list);
    workerReady = false;
    indexer.start({
      type: "init",
      dbFile: opts.dbFile ?? join(mctx.home, "kedalion.db"),
      home: mctx.home,
      accounts: list.map((a) => ({ id: a.id, dir: a.dir })),
    });
  };

  // terminal exit
  const ptyOf = (launchId: string): SessionInfo | undefined => sessions()?.list().find((s) => s.launcher === CLAUDE_LAUNCHER_KIND && s.meta?.launchId === launchId && s.exited === undefined);
  const bindTerminal = () => {
    if (unbindExit) return;
    const s = sessions();
    if (!s) return;
    unbindExit = s.onExit((info, code) => {
      if (info.launcher !== CLAUDE_LAUNCHER_KIND) return;
      const launchId = typeof info.meta?.launchId === "string" ? info.meta.launchId : undefined;
      const row = launchId ? launches.get(launchId) : undefined;
      if (!launchId || !row) return;
      const userStopped = stopping.delete(launchId);
      if (row.claudeSessionId !== "") exits.set(row.claudeSessionId, { code, userStopped });
      if (!quitting && row.endedAt === null) {
        const r = lifecycle.onExit(launchId, code, now());
        publish("launch.ended", { launchId, reason: r.reason });
      }
      void refresh("exit");
    });
  };

  // refresh
  async function refreshOnce(): Promise<void> {
    if (stopped) return;
    try {
      bindTerminal();
      const t = now();
      const accts = registry.list();
      lastAccounts = accts;
      if (workerReady || initKey !== "") {
        const key = accountsKey(accts);
        if (key !== initKey && !indexer.down()) startIndexer(accts);
      }
      const c = settings();
      const active = resolveActiveAccount(accts, c.agents.accounts.activeAccount);
      const def = accts.find((a) => a.isDefault);

      const live = liveClaudeIds();
      alivePty = new Set(live.map((s) => (typeof s.meta?.launchId === "string" ? s.meta.launchId : "")));
      const screenErrors = new Map<string, string>();
      if (opts.screenLines) {
        for (const s of live) {
          const launchId = typeof s.meta?.launchId === "string" ? s.meta.launchId : "";
          const sid = launches.get(launchId)?.claudeSessionId;
          const msg = sid ? detectScreenError(opts.screenLines(s.id) ?? []) : null;
          if (sid && msg) screenErrors.set(sid, msg);
        }
      }

      const pidLive: PidEntry[] = [];
      const pidStale: PidEntry[] = [];
      for (const a of accts) {
        const r = scanPidFiles(a, pidDeps);
        pidLive.push(...r.live);
        pidStale.push(...r.stale);
      }
      lastPid = { live: pidLive, stale: pidStale };

      const { adopted } = lifecycle.bindByPid(pidLive, t);
      for (const a of adopted) {
        sessionUser.dropMarks(a.from);
        const project = lastRows.find((r) => r.id === a.from)?.project;
        if (project) treeStore.replaceClearedId(project, a.from, a.to);
      }

      const all = launches.list();
      const merged = mergeSessions({
        now: t,
        activeAccount: active?.id ?? "",
        defaultAccount: def?.id ?? "",
        cache: cacheList(),
        sessionUser,
        liveLaunches: all.filter((l) => l.endedAt === null),
        allLaunches: all,
        pidLive,
        pidStale,
        ptyAlive: (id) => alivePty.has(id),
        exits,
        screenErrors,
        latest,
        accountLatest,
        accountStartup,
        accountStartupWindow,
        windowOf,
        facts,
        projects: agentsProjects.list(),
        tracker,
        hidden,
      });
      lastRows = merged.rows;
      lastMeta = merged.meta;

      const byId = new Map(merged.rows.map((r) => [r.id, r]));
      for (const ch of transitions.diff(merged.rows)) {
        const row = byId.get(ch.id);
        if (!row) continue;
        const projectName = merged.meta.get(ch.id)?.projectName || lastSegment(row.cwd);
        hooks.runHook({
          claudeSessionId: ch.id,
          launchId: row.launchId ?? "",
          status: ch.to,
          label: row.displayName,
          project: merged.meta.get(ch.id)?.projectName ?? "",
          cwd: row.cwd ?? "",
        });
        const toast = statusToast(ch.to);
        if (toast && c.agents[toast.switch] && ch.id !== shownId) {
          notifyAgents(`${toast.prefix}: ${projectName}`, row.displayName, { url: sessionLink(ch.id) });
        }
      }

      if (shownId && !held.has(shownId)) {
        const row = byId.get(shownId);
        if (row && (row.status === "done" || row.status === "exited")) {
          tracker.acknowledge(shownId);
          timers.setTimeout(() => void refresh("ack"), 0);
        }
      }

      publishRows(merged.rows);
    } catch (e) {
      log("error", `refresh failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    }
  }

  function publishRows(rows: AgentSessionView[]): void {
    const shape = JSON.stringify(rows.map((r) => ({ ...r, status: undefined, statusSince: undefined })));
    const statuses = JSON.stringify(rows.map((r) => [r.id, r.status]));
    if (shape !== lastShape) {
      lastShape = shape;
      lastStatuses = statuses;
      publish("agents.sessions", rows);
    } else if (statuses !== lastStatuses) {
      lastStatuses = statuses;
      publish("agents.status", Object.fromEntries(rows.map((r) => [r.id, r.status])));
    }
  }

  const runner = createFoldedRunner<string>(refreshOnce, (_a, b) => b);
  async function refresh(reason: string): Promise<void> {
    runner.request(reason);
    await runner.idle();
  }

  // worker messages
  function afterScan(): void {
    if (indexer.down()) return;
    const c = settings();
    const t = now();
    const archived = c.agents.autoSettle ? sessionUser.autoArchive(lastRows.map((r) => ({ id: r.id, status: r.status, updatedAt: r.updatedAt, project: r.project, archived: r.archived })), t) : [];
    const existing = new Set<string>([...cacheList().map((r) => r.id), ...lastRows.map((r) => r.id)]);
    const pruned = sessionUser.pruneMarks(existing);
    if (archived.length > 0 || pruned > 0) void refresh("scanComplete");
  }

  indexer.onMessage((msg: WorkerToMain) => {
    if (stopped) return;
    switch (msg.type) {
      case "ready":
        workerReady = true;
        liveLimits.start();
        postSnapshot();
        indexer.post({ type: "scan", quick: false });
        return;
      case "changed":
        if (msg.topic === "sessions") {
          cacheRows = null;
          void refresh("indexer");
        } else if (msg.topic === "usage") scheduleUsage();
        return;
      case "scanComplete":
        cacheRows = null;
        void refresh("scanComplete").then(afterScan);
        return;
      case "toast":
        notifyAgents(msg.toast.title, msg.toast.body);
        return;
      case "statusline":
        for (const x of msg.latest) latest.set(x.claudeSessionId, x);
        loadWindows();
        scheduleUsage();
        void refresh("statusline");
        return;
      case "tailFacts":
        facts.set(msg.sessionId, { agentsPending: (msg.agentsPending ?? 0) > 0 });
        void refresh("tailFacts");
        return;
      case "error":
        log("warn", `indexer: ${msg.message}`);
        return;
      default:
        return;
    }
  });

  // watchers and timers
  const dailyTasks = () => {
    const c = settings();
    trash.purge(c.agents.trashRetentionDays);
    launches.purge(NINETY_DAYS_MS, now());
  };
  const watch: IndexWatch = createIndexWatch({
    dirs: () => lastAccounts.map((a) => join(a.dir, "sessions")),
    watch: opts.watch,
    setTimer: opts.setTimer,
    onTrigger: (kind) => {
      if (kind === "reconcile") {
        fx.sync();
        const day = dayOf(now());
        if (day !== maintenanceDay) {
          maintenanceDay = day;
          dailyTasks();
        }
      }
      void refresh(kind);
    },
  });
  const tick = timers.setInterval(() => {
    if (subscribers("agents.sessions") > 0) void refresh("tick");
  }, 1000);

  const traceTopic = agentsTopics().find((t: TopicDef) => t.name === "agents.trace") as TopicDef;
  const tracePushed = new Map<string, string>();
  const traceTimer = timers.setInterval(() => {
    for (const [id, m] of lastMeta) {
      if (!m.path || subscribers(topicName(traceTopic, id)) === 0) continue;
      try {
        const { steps, cwd } = traceCache.get(m.path, { costOf, windowOf });
        const stamp = `${steps.length}:${m.path}`;
        if (tracePushed.get(id) === stamp) continue;
        tracePushed.set(id, stamp);
        publish(topicName(traceTopic, id), { steps, ...(cwd ? { cwd } : {}) });
      } catch {
        // unreadable transcript: skipped
      }
    }
  }, 500);

  const settingsOff = mctx.config.onChange((keys) => {
    if (!keys.some((k) => k === "agents" || k === "usage")) return;
    if (keys.includes("agents")) command.invalidate();
    fx.sync();
    git.recheck();
    if (workerReady) postSnapshot();
    else scheduleUsage();
    void refresh("settings");
  });

  // service
  const traceCache = createTraceCache();
  let tailer: Tailer | undefined;
  const rowOf = (id: unknown): AgentSessionView | undefined => (typeof id === "string" ? lastRows.find((r) => r.id === id) : undefined);
  const treeSessions = () =>
    lastRows.map((r) => ({ id: r.id, project: r.project ?? "", account: r.account, updatedAt: r.updatedAt, pinned: r.pinned, status: r.status }));
  const unknownSession = { ok: false, error: "unknownSession" } as const;
  const activeAccount = () => resolveActiveAccount(registry.list(), settings().agents.accounts.activeAccount);
  const stopLaunch = (launch: LaunchRow, reason: string): void => {
    stopping.add(launch.id);
    if (launch.endedAt === null) {
      launches.end(launch.id, reason, now());
      publish("launch.ended", { launchId: launch.id, reason });
    }
    const pty = ptyOf(launch.id);
    if (pty) {
      try {
        sessions()?.close(pty.id);
      } catch (e) {
        log("warn", `close pty failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else stopping.delete(launch.id);
  };
  const launchOfSession = (id: string): LaunchRow | undefined =>
    launches
      .list()
      .filter((l) => l.endedAt === null && l.claudeSessionId === id)
      .pop();
  const livePids = (id: string): PidEntry[] => lastPid.live.filter((e) => e.sessionId === id);
  const deletePidFiles = (e: PidEntry) => {
    for (const f of [e.file, ...e.keyFiles]) rmSync(f, { force: true });
  };
  const afterAccounts = () => {
    lastAccounts = registry.list();
    if (workerReady) postSnapshot();
    fx.sync();
    void refresh("accounts");
  };

  const actions: Record<string, (i: Record<string, any>, signal: AbortSignal) => unknown> = {
    async prepare(i) {
      const r = await preparer.prepare({ account: i.account, sessionId: i.sessionId, dir: i.dir });
      if (!r.ok && r.error === "claudeNotFound") return { ...r, message: CLAUDE_NOT_FOUND };
      return r;
    },
    "session.stop": async (i) => {
      const row = rowOf(i.sessionId);
      if (!row) return unknownSession;
      tracker.acknowledge(row.id);
      const launch = launchOfSession(row.id);
      const removed = !hasTranscript(row.account, row.id);
      if (launch) {
        stopLaunch(launch, "stop");
      } else if (row.external) {
        const ok = await mctx.confirm.ask({
          title: "Stop session",
          message: `Stop the Claude session "${row.displayName}"? It was not started by Kedalion and its process tree will be killed.`,
          ok: "Stop",
          danger: true,
        });
        if (!ok.ok) return { ok: false, error: "cancelled" };
        for (const e of livePids(row.id)) kill(e.pid);
      }
      void refresh("stop");
      return { ok: true, removed };
    },
    "session.close": (i) => {
      const row = rowOf(i.sessionId);
      if (!row) return unknownSession;
      if (!row.hanging) return { ok: false, error: "notHanging" };
      for (const e of lastPid.stale.filter((s) => s.sessionId === row.id)) deletePidFiles(e);
      void refresh("close");
      return { ok: true };
    },
    "session.restart": async (i) => {
      const row = rowOf(i.sessionId);
      const plan = lifecycle.planRestart(
        { known: row !== undefined, external: row?.external ?? false, sessionId: String(i.sessionId), hasTranscript: row ? hasTranscript(row.account, row.id) : false },
        newId(),
      );
      if (!plan.ok) return { ok: false, error: plan.error };
      const cwd = row!.cwd ?? "";
      const problem = lifecycle.cwdProblem(cwd);
      if (problem) return { ok: false, ...problem };
      const old = launchOfSession(row!.id);
      if (old) stopLaunch(old, "stop");
      exits.delete(row!.id);
      const r = await preparer.prepare({ account: row!.account, sessionId: plan.sessionId, dir: cwd });
      void refresh("restart");
      return r;
    },
    "session.takeover": async (i) => {
      const row = rowOf(i.sessionId);
      if (!row) return unknownSession;
      if (!row.external && !row.hanging) return { ok: false, error: "notExternal" };
      for (const e of lastPid.stale.filter((s) => s.sessionId === row.id)) deletePidFiles(e);
      const pids = livePids(row.id);
      for (const e of pids) kill(e.pid);
      let dead = pids.every((e) => !pidDeps.processAlive(e.pid));
      for (let n = 0; n < 30 && !dead; n++) {
        await sleep(100);
        dead = pids.every((e) => !pidDeps.processAlive(e.pid));
      }
      void refresh("takeover");
      return { ok: dead };
    },
    "session.delete": (i) => {
      const ids: string[] = Array.isArray(i.ids) ? i.ids : [i.id];
      const deleted: string[] = [];
      const skipped: { id: string; error: string }[] = [];
      for (const id of ids) {
        const row = rowOf(id);
        const cached = cacheList().find((r) => r.id === id && (!row || r.account === row.account)) ?? cacheList().find((r) => r.id === id);
        const running = row ? row.live || livePids(id).length > 0 : false;
        if (running) {
          skipped.push({ id, error: "running" });
          continue;
        }
        if (!cached || !SESSION_ID.test(id)) {
          skipped.push({ id, error: "nothing" });
          continue;
        }
        sessionUser.snapshot(id, { title: row?.title ?? null, firstPrompt: row?.firstPrompt ?? null, project: row?.project ?? null, cwd: row?.cwd ?? null });
        const r = trash.trash({ id, account: cached.account, path: cached.path, title: row?.displayName ?? cached.title }, () => false);
        if (!r.ok) {
          skipped.push({ id, error: r.error === "running" ? "running" : "nothing" });
          continue;
        }
        hidden.add(id);
        const launch = launches.list().filter((l) => l.claudeSessionId === id).pop();
        const pty = launch ? sessions()?.list().find((s) => s.meta?.launchId === launch.id) : undefined;
        if (pty) sessions()?.close(pty.id);
        deleted.push(id);
      }
      if (deleted.length) {
        indexer.post({ type: "reconcile" });
        void refresh("delete");
      }
      return { deleted, skipped };
    },
    "trash.list": () => ({ entries: trash.list() }),
    "trash.restore": (i) => {
      const entry = trash.list().find((e) => e.id === i.id);
      const r = trash.restore(String(i.id), accountDirOf);
      if (!r.ok) return r;
      hidden.delete(String(i.id));
      cacheRows = null;
      indexer.post({ type: "reconcile" });
      void refresh("restore");
      return { ok: true, id: String(i.id), title: entry?.title ?? null };
    },
    "trash.empty": () => trash.empty(),
    seen: (i) => {
      tracker.acknowledge(String(i.sessionId));
      held.delete(String(i.sessionId));
      void refresh("seen");
      return { ok: true };
    },
    unread: (i) => {
      const id = String(i.sessionId);
      tracker.markUnread(id);
      held.add(id);
      void refresh("unread");
      return { ok: true };
    },
    shown: (i) => {
      const id: string | null = i.sessionId ?? null;
      if (id !== shownId) held.delete(id ?? "");
      shownId = id;
      const row = id ? rowOf(id) : undefined;
      git.setShown(row?.cwd ?? null);
      if (id && !held.has(id)) tracker.acknowledge(id);
      void refresh("shown");
      return { ok: true };
    },
    preview: (i) => {
      tailer?.stop();
      tailer = undefined;
      const row = rowOf(i.sessionId);
      const path = row ? lastMeta.get(row.id)?.path : null;
      if (row && path && row.external) {
        tailer = createTailer(path, {
          parser: () => createTraceParser({ costOf, windowOf }),
          onSteps: (events) => publish("agents.tail", { sessionId: row.id, events }),
        });
      }
      return { ok: true };
    },
    lastResponse: (i) => {
      const path = lastMeta.get(String(i.sessionId))?.path;
      return { text: path ? lastResponse(path) : null };
    },
    "sessionState.patch": (i) => {
      try {
        const id = String(i.id);
        let guard = 0;
        if (i.pinned !== undefined) {
          while ((sessionUser.get(id)?.pinned ?? null) !== i.pinned && guard++ < 3) sessionUser.patch({ id, pinned: "cycle" });
        }
        sessionUser.patch({ id, name: i.name, archived: i.archived });
        void refresh("sessionState");
        return { ok: true };
      } catch (e) {
        if (e instanceof AppError) return { ok: false, error: "invalid" };
        throw e;
      }
    },
    "accounts.list": () => {
      const accounts = registry.list();
      return { accounts, active: resolveActiveAccount(accounts, settings().agents.accounts.activeAccount)?.id ?? "" };
    },
    "accounts.setActive": async (i) => {
      const hit = registry.list().find((a) => normDir(a.dir) === normDir(String(i.dir)));
      if (!hit && i.dir !== "") return { ok: false, error: "unknownAccount" };
      await mctx.config.patch({ agents: { accounts: { activeAccount: hit ? hit.dir : "" } } });
      void refresh("setActive");
      return { ok: true };
    },
    "accounts.prefs.get": () => prefs.get(),
    "accounts.prefs.put": (i) => {
      const r = prefs.put(i);
      if (r.ok) {
        publish("agents.accountPrefs", r.prefs);
        if (workerReady) postSnapshot();
        else scheduleUsage();
      }
      return r;
    },
    "accounts.add": (i) => {
      const r = admin.add(String(i.name), i.share);
      if (r.ok) afterAccounts();
      return r;
    },
    "accounts.edit": (i) => {
      const r = admin.edit(String(i.id), i.share);
      if (r.ok && i.share !== undefined) afterAccounts();
      return r;
    },
    "accounts.delete": (i) => {
      const r = admin.remove(String(i.id));
      if (r.ok) afterAccounts();
      return r;
    },
    "statusline.status": async () => {
      const out: Record<string, unknown> = {};
      for (const a of registry.list()) out[a.id] = await installer.status(a.id);
      return { accounts: out };
    },
    "statusline.install": async (i) => {
      const r = await installer.install(String(i.account));
      if (r.ok) answerStatuslinePrompt("yes");
      return r;
    },
    "statusline.prompt": async () => {
      if (statuslineAnswer()) return { show: false };
      for (const a of registry.list()) {
        if ((await installer.status(a.id)).installed) {
          answerStatuslinePrompt("yes");
          return { show: false };
        }
      }
      return { show: true };
    },
    "statusline.decline": () => {
      answerStatuslinePrompt("no");
      return { ok: true };
    },
    "statusline.uninstall": (i) => installer.uninstall(String(i.account)),
    "budget.list": () => ({ budgets: budgets.list(usageSnapshot(), now()) }),
    "budget.put": (i) => afterBudget(budgets.put(i)),
    "budget.delete": (i) => afterBudget({ ok: budgets.delete(String(i.id)) }),
    "calibration.put": (i) => afterBudget(budgets.calibration.put(i)),
    "calibration.clear": (i) => afterBudget((budgets.calibration.clear(i), { ok: true })),
    "otherUsage.put": (i) => afterBudget(budgets.otherUsage.put(i)),
    "otherUsage.clear": (i) => afterBudget((budgets.otherUsage.clear(i), { ok: true })),
    skills: async (i) => {
      const a = activeAccount();
      return { skills: a ? await listSkillsPage(a.dir, i.folder) : [] };
    },
    trace: (i) => {
      const meta = lastMeta.get(String(i.sessionId));
      if (!meta?.path) return unknownSession;
      const { steps, cwd } = traceCache.get(meta.path, { costOf, windowOf });
      const row = rowOf(i.sessionId);
      const subagents = subagentsOf(meta.path, { sessionRunning: row?.status === "running" || row?.status === "needs-you", costOf, windowOf });
      return { steps, ...(cwd ? { cwd } : {}), ...(subagents.length ? { subagents } : {}) };
    },
    "trace.agent": (i) => {
      const meta = lastMeta.get(String(i.sessionId));
      if (!meta?.path) return unknownSession;
      const file = subagentFile(meta.path, String(i.agentId), i.runId);
      if (!file) return { steps: [] };
      const { steps, cwd } = readTraceFull(file, { costOf, windowOf });
      return { steps, ...(cwd ? { cwd } : {}) };
    },
    "trace.shot": (i) => {
      const meta = lastMeta.get(String(i.sessionId));
      if (!meta?.path) return unknownSession;
      const file = i.agentId ? subagentFile(meta.path, String(i.agentId), i.runId) : meta.path;
      let url: string | undefined;
      try {
        if (file) url = shotUrlOf(readFileSync(file, "utf8"), String(i.toolUseId));
      } catch {
        url = undefined;
      }
      return url ? { url } : { ok: false, error: "noShot" };
    },
    "trace.files": async (i) => {
      const meta = lastMeta.get(String(i.sessionId));
      if (!meta?.path) return unknownSession;
      const { steps, cwd } = traceCache.get(meta.path, { costOf, windowOf });
      return fileStatus(steps, cwd ?? rowOf(i.sessionId)?.cwd ?? undefined, {
        git: (opts.git ?? getGit()) as unknown as { status(o: { cwd: string }): Promise<{ files: { path: string; index: string; worktree: string; group: string }[] }> },
      });
    },
    "projects.list": async () => {
      await agentsProjects.refresh();
      await refresh("projects");
      return { projects: agentsProjects.list() };
    },
    "projects.add": async (i) => {
      const r = await agentsProjects.add(String(i.path));
      if (!r.ok) return { ...r, message: "The path must be an existing folder." };
      indexer.post({ type: "reconcile" });
      scheduleUsage();
      void refresh("projects");
      return r;
    },
    "projects.remove": (i) => {
      const ok = agentsProjects.remove(projectKeyOfPath(String(i.path)));
      if (ok) void refresh("projects");
      return { ok };
    },
    "projects.suggestions": async () => ({ suggestions: await agentsProjects.suggestions() }),
    "tree.get": () => treeStore.get(treeSessions()),
    "tree.patch": (i) => treeStore.patch(i as { op: string }, treeSessions()),
  };

  function afterBudget<T>(result: T): T {
    if (workerReady) postSnapshot();
    else scheduleUsage();
    fx.sync();
    return result;
  }

  const admin = createAccountAdmin({
    home: opts.userHome ?? homedir(),
    registry,
    liveSessionOf: (accountId) =>
      lastRows.some((r) => r.account === accountId && (r.live || r.launchId !== null)) ||
      lastPid.live.some((e) => e.account === accountId) ||
      launches.list().some((l) => l.endedAt === null && l.account === accountId),
    activeDir: () => activeAccount()?.dir ?? "",
    onDeleted: (id) => {
      prefs.drop(id);
      void installer.forget(id);
      budgets.dropAccount(id);
    },
  });

  const service: AgentsService = {
    sessions: () => lastRows,
    async action(name, body, signal) {
      const fn = actions[name];
      if (!fn) throw new AppError("notfound", "unknownAction", `Unknown agents action: ${name}`);
      return fn(input(body), signal);
    },
    async *stream(name, body, signal) {
      if (name !== "search") throw new AppError("notfound", "unknownAction", `Unknown agents stream: ${name}`);
      const q = String(input(body).q ?? "").trim();
      if (!q) return;
      const files = lastRows.flatMap((r) => {
        const p = lastMeta.get(r.id)?.path;
        return p ? [{ sessionId: r.id, path: p }] : [];
      });
      yield* searchSessions(files, q, signal);
    },
  };

  // restore (crash): relaunch the launches the previous run left open
  async function restore(): Promise<void> {
    const failed: string[] = [];
    const s = sessions();
    const available = await command.available();
    for (const l of crashed) {
      if (l.claudeSessionId === "" || !s || !available) {
        failed.push(l.id);
        continue;
      }
      const resume = hasTranscript(l.account, l.claudeSessionId);
      const sessionId = resume ? l.claudeSessionId : newId();
      if (lifecycle.cwdProblem(l.cwd)) {
        failed.push(l.id);
        continue;
      }
      try {
        launches.replaceSession(l.id, sessionId);
        const args = { account: l.account, launchId: l.id, sessionId, resume };
        pending.put({ launchId: l.id, account: l.account, cwd: l.cwd, sessionId });
        const entry = launcher.launcher;
        const argv = entry.command(args, { shell: [] });
        s.create({
          argv,
          cwd: l.cwd,
          env: (entry.env?.(args) ?? {}) as Record<string, string>,
          cols: 120,
          rows: 30,
          label: "Claude",
          launcher: CLAUDE_LAUNCHER_KIND,
          meta: entry.meta?.(args),
        });
      } catch (e) {
        log("warn", `restore failed for ${l.id}: ${e instanceof Error ? e.message : String(e)}`);
        launches.end(l.id, "crash", now());
        failed.push(l.id);
      }
    }
    if (failed.length > 0) {
      notifyAgents("Claude sessions not restored", `${failed.length} Claude session${failed.length === 1 ? "" : "s"} could not be restored.`, { force: true });
    }
    await refresh("restore");
  }

  // start
  try {
    await installer.fixUp();
  } catch (e) {
    log("warn", `statusline fixUp failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  dailyTasks();
  await agentsProjects.refresh();
  bindTerminal();
  startIndexer();
  fx.sync();
  await refresh("start");

  return {
    service,
    refresh,
    launcher,
    snapshot,
    restore,
    quitGuard() {
      const livePty = new Set(liveClaudeIds().map((s) => (typeof s.meta?.launchId === "string" ? s.meta.launchId : "")));
      const count = lastRows.filter((r) => r.launchId !== null && livePty.has(r.launchId) && (r.status === "running" || r.status === "needs-you" || r.shellOnly)).length;
      if (count === 0) return undefined;
      return count === 1 ? "1 Claude session is working and will be stopped." : `${count} Claude sessions are working and will be stopped.`;
    },
    quit() {
      quitting = true;
      for (const l of launches.list()) if (l.endedAt === null) launches.end(l.id, "quit", now());
    },
    async stop() {
      if (stopped) return;
      if (!indexer.down()) {
        await new Promise<void>((resolve) => {
          const off = indexer.onMessage((m) => {
            if (m.type === "flushed") {
              off();
              resolve();
            }
          });
          const t = timers.setTimeout(() => {
            off();
            resolve();
          }, FLUSH_WAIT_MS);
          indexer.post({ type: "flush" });
          void t;
        });
      }
      stopped = true;
      liveLimits.stop();
      setAgentsSnapshot(undefined);
      watch.stop();
      timers.clearInterval(tick);
      timers.clearInterval(traceTimer);
      if (usageTimer !== undefined) timers.clearTimeout(usageTimer);
      tailer?.stop();
      git.stop();
      fx.stop();
      settingsOff();
      unbindExit?.();
      await indexer.stop();
    },
  };
}
