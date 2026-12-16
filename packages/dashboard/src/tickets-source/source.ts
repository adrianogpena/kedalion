import { requestRefresh } from "@kedalion/collectors";
import { AppError } from "@kedalion/contract";
import { jiraProjectKeys as realProjectKeys, jiraSearchKeys as realSearchKeys, type JiraIssue, mapJiraIssue } from "../ext/g9";
import { prPool as realPrPool, type TrackedPr } from "../ext/g8";
import { applyAutoMove, boardKeys, createTicketStore, jiraDrift, linkTickets, ticketFields, type LinkPod, type Ticket, type TicketLink, type Unlinked } from "../ext/g10";
import type { Pod } from "../pods/types";
import type { DashboardSource, PanelKind, SourceCtx } from "../types";

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const JIRA_FIELDS = ["summary", "status", "issuetype", "priority", "assignee", "reporter", "updated", "duedate"];

export interface TicketsConfig {
  ticketPattern?: string;
  autoMove?: boolean;
  readyLabel?: string[] | string;
  notify?: boolean;
  [key: string]: unknown;
}

export interface Drift {
  expected: string;
  direction: "ahead" | "behind";
  muted: boolean;
}

export interface TicketsData {
  statuses: string[];
  tickets: Ticket[];
  links: Record<string, TicketLink>;
  unlinked: Unlinked[];
  ignored: string[];
  pods: Pod[];
  jira: Record<string, JiraIssue>;
  jiraBaseUrl: string;
  drift: Record<string, Drift>;
  prError?: boolean;
}

export interface TicketsDeps {
  prPool: typeof realPrPool;
  jiraSearchKeys: typeof realSearchKeys;
  jiraProjectKeys: typeof realProjectKeys;
  /** How long a GitHub or Jira answer is reused; default 20 s. */
  remoteCacheMs?: number;
}

const defaultDeps = (): TicketsDeps => ({ prPool: realPrPool, jiraSearchKeys: realSearchKeys, jiraProjectKeys: realProjectKeys });

const labelsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" && v ? [v] : []);

const holdOf = (err: unknown): number | undefined => {
  const wait = err instanceof AppError && err.code === "source-rate-limited" ? err.params?.retryAfterMs : undefined;
  return typeof wait === "number" ? wait : undefined;
};

/** Pods of every stored Pods item (`pods:*` is synchronous in the real host); [] when collectors are absent. */
function readPods(ctx: SourceCtx): Pod[] {
  const out: Pod[] = [];
  try {
    const off = ctx.subscribe("pods:*", (data) => {
      out.length = 0;
      if (!Array.isArray(data)) return;
      for (const item of data as { data?: { pods?: unknown } }[]) {
        const pods = item?.data?.pods;
        if (Array.isArray(pods)) out.push(...(pods as Pod[]));
      }
    });
    off();
  } catch {
    return [];
  }
  return out;
}

const shown = (v: unknown, empty: string): string => (typeof v === "string" && v !== "" ? v : empty);

function jiraEvents(key: string, prevSig: string | undefined, now: JiraIssue): { heading: string; line: string }[] {
  if (prevSig === undefined) return [];
  let prev: unknown;
  try {
    prev = JSON.parse(prevSig);
  } catch {
    return [];
  }
  if (!Array.isArray(prev)) return [];
  const fields: [string, unknown, string, string][] = [
    ["Status", prev[0], now.status, "No status"],
    ["Assignee", prev[1], now.assignee, "Unassigned"],
    ["Priority", prev[2], now.priority, "No priority"],
  ];
  return fields.filter(([, before, after]) => before !== after).map(([heading, before, after, empty]) => ({ heading, line: `${key}: ${shown(before, empty)} -> ${shown(after, empty)}` }));
}

/** Remote answers are reused this long, so a refetch after a board action stays local; the 60 s poll still sees fresh data. */
const REMOTE_CACHE_MS = 20_000;

export function createTicketsSource(deps: TicketsDeps = defaultDeps()): DashboardSource<TicketsConfig, TicketsData> {
  const cacheMs = deps.remoteCacheMs ?? REMOTE_CACHE_MS;
  const remote = { prs: new Map<string, { at: number; value: TrackedPr[] }>(), jira: new Map<string, { at: number; value: { jira: Record<string, JiraIssue>; baseUrl: string } }>() };
  return {
    id: "tickets",
    fields: ticketFields(),
    ttl: 60_000,
    unchangedBackoff: true,
    notifies: true,
    connections: ["github", "jira"],
    settings: ["dashboard.tickets", "dashboard.github"],
    async fetch(config, ctx) {
      const settings = ctx.settings();
      const store = createTicketStore(ctx.db);
      const board0 = store.read();
      const columns = settings.tickets.columns;
      const readyLabel = labelsOf(config.readyLabel);
      const pattern = typeof config.ticketPattern === "string" ? config.ticketPattern : "";

      const hasGithub = ctx.hasConnection("github");
      const ticketKeys = board0.tickets.flatMap((t) => [t.key, ...t.aliases]);
      const jiraKeys = board0.tickets.map((t) => t.key).filter((k) => KEY_RE.test(k));

      const loadPrs = async (): Promise<{ prs: TrackedPr[]; prError: boolean }> => {
        if (!hasGithub) return { prs: [], prError: false };
        const cacheKey = JSON.stringify([ticketKeys, readyLabel]);
        const hit = remote.prs.get(cacheKey);
        if (hit && ctx.now() - hit.at < cacheMs) return { prs: hit.value, prError: false };
        try {
          const conn = await ctx.connection("github");
          const prs = await deps.prPool(ctx, conn, ticketKeys, { readyLabel });
          remote.prs.clear();
          remote.prs.set(cacheKey, { at: ctx.now(), value: prs });
          return { prs, prError: false };
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") throw err;
          if (ctx.signal.aborted) throw err;
          const wait = holdOf(err);
          if (wait !== undefined) ctx.hold(wait);
          return { prs: [], prError: true };
        }
      };

      const loadJira = async (): Promise<{ jira: Record<string, JiraIssue>; baseUrl: string; ok: boolean }> => {
        if (!ctx.hasConnection("jira")) return { jira: {}, baseUrl: "", ok: false };
        const cacheKey = JSON.stringify(jiraKeys);
        const hit = remote.jira.get(cacheKey);
        if (hit && ctx.now() - hit.at < cacheMs) return { ...hit.value, ok: jiraKeys.length > 0 };
        let baseUrl = "";
        try {
          const conn = await ctx.connection("jira");
          baseUrl = conn.baseUrl.trim().replace(/\/+$/, "");
          const raw = jiraKeys.length ? await deps.jiraSearchKeys(ctx, conn, jiraKeys, JIRA_FIELDS) : [];
          const jira: Record<string, JiraIssue> = {};
          for (const r of raw) jira[String(r.key).toUpperCase()] = mapJiraIssue(r, baseUrl);
          remote.jira.clear();
          remote.jira.set(cacheKey, { at: ctx.now(), value: { jira, baseUrl } });
          return { jira, baseUrl, ok: jiraKeys.length > 0 };
        } catch (err) {
          if (ctx.signal.aborted) throw err;
          const wait = holdOf(err);
          if (wait !== undefined) ctx.hold(wait);
          return { jira: {}, baseUrl, ok: false };
        }
      };

      const [{ prs, prError }, { jira, baseUrl: jiraBaseUrl, ok: jiraOk }] = await Promise.all([loadPrs(), loadJira()]);

      if (jiraOk) {
        const withJira = board0.tickets.filter((t) => jira[t.key.toUpperCase()]);
        const issue = (t: Ticket): JiraIssue => jira[t.key.toUpperCase()] as JiraIssue;
        ctx.changes(withJira, {
          key: (t) => t.key,
          sig: (t) => JSON.stringify([issue(t).status, issue(t).assignee, issue(t).priority]),
          title: "Tickets",
          line: (t) => `${t.key}: ${issue(t).status}`,
          events: (t, prevSig) => jiraEvents(t.key, prevSig, issue(t)),
          url: (t) => issue(t).url,
          panel: "tickets",
        });
      }

      const pods = readPods(ctx);
      const linkPods: LinkPod[] = pods;
      const { links, unlinked, unlinkedKeys } = linkTickets(board0, prs, linkPods, pattern);

      if (!prError && pods.length > 0 && board0.ignored.length) {
        const seen = new Set(unlinkedKeys.map((k) => k.toUpperCase()));
        if (board0.ignored.some((k) => !seen.has(k.toUpperCase()))) {
          store.update((b) => {
            b.ignored = b.ignored.filter((k) => seen.has(k.toUpperCase()));
          });
        }
      }

      if (hasGithub && !prError) {
        const now = ctx.now();
        store.update((b) => {
          applyAutoMove(b, links, { columns, targets: settings.tickets.autoMoveColumns, readyLabel, autoMove: config.autoMove !== false, now });
        });
      }

      const board = store.read();
      const drift: Record<string, Drift> = {};
      for (const t of board.tickets) {
        const d = jiraDrift(t, jira[t.key.toUpperCase()]?.status, columns, settings.tickets.jiraStatusMap);
        if (d) drift[t.id] = d;
      }

      void requestRefresh("ticket-keys").catch(() => {});
      return { statuses: [...columns], tickets: board.tickets, links, unlinked, ignored: board.ignored, pods, jira, jiraBaseUrl, drift, ...(prError ? { prError } : {}) };
    },
  };
}

export interface TicketKeysData {
  keys: string[];
  prefixes: string[];
}

export function createTicketKeysSource(deps: Pick<TicketsDeps, "jiraProjectKeys"> = defaultDeps()): DashboardSource<Record<string, never>, TicketKeysData> {
  return {
    id: "ticket-keys",
    fields: [],
    async fetch(_config, ctx) {
      const keys = [...(boardKeys(ctx.db) ?? [])];
      const prefixes = [...new Set((await deps.jiraProjectKeys(ctx).catch(() => [] as string[])).map((k) => k.toUpperCase()))];
      return { keys, prefixes };
    },
  };
}

export const ticketSourceList = (): DashboardSource[] => [createTicketsSource(), createTicketKeysSource()];

export const ticketKindList = (): PanelKind[] => [
  { id: "tickets", category: "core", size: { w: 12, h: 12, minW: 2, minH: 5 }, fields: ticketFields(), source: "tickets", allowMultiple: false },
];
