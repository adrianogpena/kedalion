import { dashboardInvalid, dashboardNotFound } from "../base/errors";
import { githubGraphql, githubRest } from "../github/client";
import { fetchPrItem } from "../github/sources";
import type { ResolvedConnection, SourceAction, SourceCtx } from "../types";
import { parseBotComments, type BotComment, type BotEntry } from "./bot";
import { isRcComment, parseRcComment, type RcInfo } from "./rc";
import { mapThreads, type ThreadNode, type ThreadsInfo } from "./threads";

const THREADS_QUERY = `query($o: String!, $n: String!, $p: Int!) {
  repository(owner: $o, name: $n) { pullRequest(number: $p) {
    reviewThreads(first: 100) { nodes { isResolved isOutdated path line originalLine comments(first: 30) { totalCount nodes { author { login } body createdAt url } } } }
  } }
}`;

export interface PrExtra {
  rc: RcInfo | null;
  bot: BotEntry[];
  threads: ThreadsInfo;
}

const PAGES = 5;

/** The RC build comment, the bot comments and the unresolved review threads of one PR (`repo` is `owner/name`). */
export async function fetchPrExtra(ctx: SourceCtx, conn: ResolvedConnection, repo: string, number: number, botLogin: string, rcMarker: string): Promise<PrExtra> {
  let found: string | null = null;
  const botComments: BotComment[] = [];
  const login = botLogin.toLowerCase();
  for (let page = 1; page <= PAGES; page++) {
    const list = await githubRest<{ body?: string | null; user?: { login?: string } | null; updated_at?: string; html_url?: string }[]>(
      ctx,
      conn,
      `repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`,
    );
    for (const c of list) {
      if (!c.body || (c.user?.login ?? "").toLowerCase() !== login) continue;
      const rc = isRcComment(c.body, rcMarker);
      if (rc) found = c.body;
      botComments.push({ body: c.body, updatedAt: c.updated_at ?? "", url: c.html_url ?? "", rc });
    }
    if (list.length < 100) break;
  }
  let threads = mapThreads([]);
  try {
    const [owner, name] = repo.split("/");
    const res = await githubGraphql<{ repository?: { pullRequest?: { reviewThreads?: { nodes?: (ThreadNode | null)[] } } | null } | null }>(ctx, conn, THREADS_QUERY, { o: owner, n: name, p: number });
    threads = mapThreads(res.repository?.pullRequest?.reviewThreads?.nodes ?? []);
  } catch (err) {
    if (ctx.signal.aborted) throw err;
  }
  return { rc: found ? parseRcComment(found) : null, bot: parseBotComments(botComments, botLogin), threads };
}

const REQUIRED = "A pull request is required.";

/** `{repo, number}` or a `dashboardInvalid` error; `.` and `..` segments are rejected. */
export function parsePrPayload(payload: unknown): { repo: string; number: number } {
  const p = (payload ?? {}) as { repo?: unknown; number?: unknown };
  const repo = typeof p.repo === "string" ? p.repo.trim() : "";
  const number = typeof p.number === "string" && /^\d+$/.test(p.number) ? Number(p.number) : p.number;
  const parts = repo.split("/");
  if (parts.length !== 2 || !parts.every((s) => /^[\w.-]+$/.test(s) && s !== "." && s !== "..")) throw dashboardInvalid(REQUIRED);
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) throw dashboardInvalid(REQUIRED);
  return { repo, number };
}

export function githubPrActions(): { pr: SourceAction; rc: SourceAction } {
  return {
    async pr(payload, config, ctx) {
      const { repo, number } = parsePrPayload(payload);
      const conn = await ctx.connection("github");
      const pattern = typeof (config as { ticketPattern?: unknown } | null)?.ticketPattern === "string" ? (config as { ticketPattern: string }).ticketPattern : "";
      const item = await fetchPrItem(ctx, conn, repo, number, pattern);
      if (!item) throw dashboardNotFound("The pull request was not found.");
      return item;
    },
    async rc(payload, _config, ctx) {
      const { repo, number } = parsePrPayload(payload);
      const { botLogin, rcMarker } = ctx.settings().github;
      if (!botLogin) return null;
      const conn = await ctx.connection("github");
      return fetchPrExtra(ctx, conn, repo, number, botLogin, rcMarker);
    },
  };
}
