import { beforeEach, describe, expect, test } from "bun:test";
import { cleanConfig } from "../../src/base/config";
import { githubGraphql, githubRest, rateSuggestion, resetGithubClient, sharedCall } from "../../src/github/client";
import { buildQuery, countChecks, mapApprovals, mapCheckList, mapIssues, mapPullRequests, mapOptions, mergeReadiness, policyRegex, reduceChecks, searchTtl, ticketKey, withExpected } from "../../src/github/map";
import { fetchPrItem, githubListKinds, githubListSources, needRepo, resetRequiredCache } from "../../src/github/sources";
import { createTestSourceCtx, testConnection, TEST_SETTINGS } from "../../src/testing";

beforeEach(() => {
  resetGithubClient();
  resetRequiredCache();
});

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
const opts = (over: Partial<Parameters<typeof mapPullRequests>[1]> = {}) => ({ ticketPattern: "", ...over });

describe("buildQuery", () => {
  test("fixed modes", () => {
    expect(buildQuery("pr", "mine", "", "")).toBe("is:pr is:open author:@me");
    expect(buildQuery("pr", "closed", "", "")).toBe("is:pr is:closed author:@me sort:updated-desc");
    expect(buildQuery("issue", "assigned", "", "")).toBe("is:issue is:open assignee:@me");
    expect(buildQuery("issue", "mentioned", "", "")).toBe("is:issue is:open mentions:@me");
  });
  test("repo mode needs owner/name", () => {
    expect(buildQuery("pr", "repo", "a/b", "")).toBe("is:pr is:open repo:a/b");
    expect(buildQuery("issue", "repo", "a/b", "")).toBe("is:issue is:open repo:a/b");
    expect(buildQuery("pr", "repo", "", "")).toBeNull();
    expect(buildQuery("pr", "repo", "nope", "")).toBeNull();
  });
  test("custom query gets the type prefix once", () => {
    expect(buildQuery("pr", "custom", "", "org:x label:bug")).toBe("is:pr org:x label:bug");
    expect(buildQuery("pr", "custom", "", "is:pr org:x")).toBe("is:pr org:x");
    expect(buildQuery("pr", "custom", "", " ")).toBeNull();
  });
});

describe("check reduction", () => {
  const failed = { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" } as const;
  const ok = { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" } as const;
  const running = { __typename: "CheckRun", name: "test", status: "IN_PROGRESS" } as const;
  const gate = { __typename: "StatusContext", context: "gate: main", state: "PENDING" } as const;

  test("states and failing names", () => {
    expect(reduceChecks(null)).toEqual({ state: "none", failing: [] });
    expect(reduceChecks({ state: "SUCCESS" })).toEqual({ state: "pass", failing: [] });
    expect(reduceChecks({ state: "PENDING" }).state).toBe("pending");
    const r = reduceChecks({ state: "FAILURE", contexts: { nodes: [failed, { ...ok, name: "lint" }, { __typename: "StatusContext", context: "ci/x", state: "ERROR" }] } });
    expect(r).toEqual({ state: "fail", failing: ["build", "ci/x"] });
  });

  test("empty policy pattern: no check is special", () => {
    expect(policyRegex("")).toBeNull();
    expect(reduceChecks({ state: "PENDING", contexts: { nodes: [ok, gate] } }, policyRegex("")).state).toBe("pending");
  });

  test("a matching check stays pending and never counts as running", () => {
    const policy = policyRegex("GATE");
    expect(reduceChecks({ state: "PENDING", contexts: { nodes: [ok, gate] } }, policy).state).toBe("policy");
    expect(reduceChecks({ state: "PENDING", contexts: { nodes: [ok, gate, running] } }, policy).state).toBe("pending");
    expect(reduceChecks({ state: "FAILURE", contexts: { nodes: [failed, running, gate] } }, policy).state).toBe("pending");
    expect(reduceChecks({ state: "FAILURE", contexts: { nodes: [failed, gate] } }, policy).state).toBe("fail");
  });

  test("a required context that never reported is added as pending", () => {
    const rollup = { state: "SUCCESS", contexts: { nodes: [ok] } };
    const withReq = withExpected(rollup, ["build", "gate: main"]);
    expect(mapCheckList(withReq).map((d) => `${d.name}:${d.state}`).sort()).toEqual(["build:success", "gate: main:pending"]);
    expect(reduceChecks(withReq, policyRegex("gate")).state).toBe("policy");
    expect(reduceChecks(withReq, null).state).toBe("pending");
  });

  test("counts by outcome over the latest run per name", () => {
    const done = { status: "COMPLETED" };
    const r = countChecks({
      state: "PENDING",
      contexts: {
        nodes: [
          { __typename: "CheckRun", name: "a", ...done, conclusion: "SUCCESS", completedAt: "1" },
          { __typename: "CheckRun", name: "a", ...done, conclusion: "SUCCESS", completedAt: "2" },
          { __typename: "CheckRun", name: "s", ...done, conclusion: "SKIPPED" },
          { __typename: "CheckRun", name: "b", status: "IN_PROGRESS", conclusion: null },
          { __typename: "CheckRun", name: "c", ...done, conclusion: "FAILURE" },
          { __typename: "StatusContext", context: "x", state: "PENDING" },
        ],
      },
    });
    expect(r).toEqual({ passed: 2, failed: 1, pending: 2, total: 5 });
  });

  test("check list: latest run per name, failures first, javascript urls dropped", () => {
    const list = mapCheckList({
      contexts: {
        nodes: [
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", completedAt: "1", detailsUrl: "https://x/1" },
          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", completedAt: "2", detailsUrl: "javascript:alert(1)", title: "Tests failed" },
          { __typename: "StatusContext", context: "ci/x", state: "SUCCESS", targetUrl: "https://x/3", description: "ok" },
          null,
        ],
      },
    });
    expect(list.map((c) => [c.name, c.state])).toEqual([["build", "failure"], ["ci/x", "success"]]);
    expect(list[0]).toMatchObject({ url: "", note: "Tests failed" });
    expect(list[1]).toMatchObject({ url: "https://x/3", note: "ok" });
  });
});

describe("approvals", () => {
  const reviews = [
    { state: "APPROVED", author: { login: "ann" }, commit: { oid: "old" } },
    { state: "APPROVED", author: { login: "bob" }, commit: { oid: "head" } },
    { state: "CHANGES_REQUESTED", author: { login: "cy" }, commit: { oid: "head" } },
  ];
  test("an earlier commit is outdated", () => {
    expect(mapApprovals(reviews, "head", "o/r")).toEqual({ current: ["bob"], outdated: ["ann"] });
  });
  test("keepApprovalsRepos never outdates, case-insensitive", () => {
    const github = { ...TEST_SETTINGS.github, keepApprovalsRepos: ["Org/Keep"] };
    const keep = mapOptions(github, "").keepApprovals!;
    expect(mapApprovals(reviews, "head", "org/keep", keep)).toEqual({ current: ["ann", "bob"], outdated: [] });
    expect(mapApprovals(reviews, "head", "org/other", keep)).toEqual({ current: ["bob"], outdated: ["ann"] });
  });
});

describe("mapping", () => {
  test("ticket key: title, then branch, bad pattern falls back", () => {
    expect(ticketKey("ABC-12 fix", "feat/XYZ-3", "")).toBe("ABC-12");
    expect(ticketKey("fix", "feat/XYZ-3-thing", "")).toBe("XYZ-3");
    expect(ticketKey("fix", "main", "")).toBe("");
    expect(ticketKey("ABC-1", "", "(")).toBe("ABC-1");
  });
  test("merge readiness", () => {
    expect(mergeReadiness("BLOCKED")).toBe("blocked");
    expect(mergeReadiness("CLEAN")).toBe("ready");
    expect(mergeReadiness("UNSTABLE")).toBe("ready");
    expect(mergeReadiness("BEHIND")).toBe("none");
  });
  test("pull requests", () => {
    const d = mapPullRequests(
      {
        search: {
          issueCount: 7,
          nodes: [
            null,
            {
              number: 3,
              url: "u3",
              title: "ABC-9 x",
              isDraft: true,
              state: "OPEN",
              headRefName: "b",
              reviewDecision: "APPROVED",
              author: { login: "me" },
              repository: { nameWithOwner: "a/b" },
              labels: { nodes: [{ name: "bug" }] },
              commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
              updatedAt: "t",
              createdAt: "c",
              additions: 5,
              deletions: 2,
              changedFiles: 3,
              mergeable: "CONFLICTING",
              baseRefName: "main",
              autoMergeRequest: { enabledAt: "x" },
              comments: { nodes: [{ author: { login: "bot", __typename: "Bot" } }, { author: { login: "copilot-reviewer", __typename: "Bot" } }] },
              reviewThreads: {
                nodes: [
                  { isResolved: false, comments: { nodes: [{ author: { login: "rev", __typename: "User" } }] } },
                  { isResolved: true, comments: { nodes: [{ author: { login: "me", __typename: "User" } }] } },
                ],
              },
            },
          ],
        },
      },
      opts(),
    );
    expect(d.total).toBe(7);
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({ draft: true, review: "approved", ci: "pass", ticket: "ABC-9", labels: ["bug"], repo: "a/b", state: "open" });
    expect(d.items[0]).toMatchObject({ createdAt: "c", additions: 5, deletions: 2, files: 3, conflicts: true, base: "main", autoMerge: true, comments: 2, threads: 1, linked: true, checkList: [] });
  });
  test("issues", () => {
    const d = mapIssues({ search: { nodes: [{ number: 1, url: "u", title: "t", comments: { totalCount: 4 }, assignees: { nodes: [{ login: "z" }] }, milestone: { title: "M" } }] } });
    expect(d.items[0]).toMatchObject({ comments: 4, assignees: ["z"], milestone: "M" });
  });
  test("ttl: 60 s while a PR check is pending, else 5 min", () => {
    expect(searchTtl({ items: [{ ci: "pass" }] })).toBe(300_000);
    expect(searchTtl({ items: [{ ci: "pending" }] })).toBe(60_000);
    expect(searchTtl(undefined)).toBe(300_000);
  });
});

describe("rateSuggestion", () => {
  test("a fine quota gives nothing", () => {
    expect(rateSuggestion("https://a", { remaining: 500, limit: 5000 }, 300_000)).toBeUndefined();
    expect(rateSuggestion("https://a", undefined, 300_000)).toBeUndefined();
  });
  test("a low quota doubles up to 15 min and resets", () => {
    const low = { remaining: 10, limit: 5000 };
    expect(rateSuggestion("https://b", low, 300_000)).toBe(600_000);
    expect(rateSuggestion("https://b", low, 300_000)).toBe(900_000);
    expect(rateSuggestion("https://b", low, 300_000)).toBe(900_000);
    expect(rateSuggestion("https://b", { remaining: 4000, limit: 5000 }, 300_000)).toBeUndefined();
    expect(rateSuggestion("https://b", low, 300_000)).toBe(600_000);
  });
  test("state is per base URL", () => {
    const low = { remaining: 1, limit: 100 };
    expect(rateSuggestion("https://c", low, 60_000)).toBe(120_000);
    expect(rateSuggestion("https://d", low, 60_000)).toBe(120_000);
  });
});

describe("sharedCall", () => {
  test("identical concurrent calls share one request and are cached", async () => {
    let calls = 0;
    const run = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return "x";
    };
    const [a, b] = await Promise.all([sharedCall("k1", run), sharedCall("k1", run)]);
    expect([a, b, await sharedCall("k1", run), calls]).toEqual(["x", "x", "x", 1]);
  });

  test("one waiter aborting does not reject the other; the request stops when all aborted", async () => {
    let calls = 0;
    const run = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return "y";
    };
    const ac = new AbortController();
    const first = sharedCall("k2", run, ac.signal);
    const second = sharedCall("k2", run);
    ac.abort(new Error("gone"));
    await expect(first).rejects.toThrow("gone");
    expect(await second).toBe("y");
    expect(calls).toBe(1);

    let seen: AbortSignal | undefined;
    const slow = (s: AbortSignal) => {
      seen = s;
      return new Promise<string>(() => {});
    };
    const a = new AbortController();
    const b = new AbortController();
    const p1 = sharedCall("k4", slow, a.signal);
    const p2 = sharedCall("k4", slow, b.signal);
    p1.catch(() => {});
    p2.catch(() => {});
    a.abort(new Error("a"));
    await Promise.resolve();
    expect(seen?.aborted).toBe(false);
    b.abort(new Error("b"));
    await expect(p2).rejects.toThrow("b");
    await Promise.resolve();
    expect(seen?.aborted).toBe(true);
  });

  test("failures are not cached; entries expire after 30 s", async () => {
    let calls = 0;
    const run = async () => {
      if (++calls === 1) throw new Error("boom");
      return `ok${calls}`;
    };
    await expect(sharedCall("k3", run)).rejects.toThrow("boom");
    let t = 0;
    expect(await sharedCall("k3", run, undefined, () => t)).toBe("ok2");
    t = 29_000;
    expect(await sharedCall("k3", run, undefined, () => t)).toBe("ok2");
    t = 31_000;
    expect(await sharedCall("k3", run, undefined, () => t)).toBe("ok3");
  });
});

describe("client", () => {
  test("graphql: identical calls share one request, headers come from the connection", async () => {
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      fetch: async () => json({ data: { v: 1 } }),
    });
    const conn = await ctx.connection("github");
    const [a, b] = await Promise.all([githubGraphql(ctx, conn, "query { v }", {}), githubGraphql(ctx, conn, "query { v }", {})]);
    expect(a).toEqual({ v: 1 });
    expect(b).toEqual({ v: 1 });
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0]?.url).toBe("https://github.test/graphql");
    expect((ctx.requests[0]?.init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    await githubGraphql(ctx, conn, "query { v }", { x: 1 });
    expect(ctx.requests).toHaveLength(2);
    await githubGraphql(ctx, testConnectionOther(conn), "query { v }", {});
    expect(ctx.requests).toHaveLength(3);
  });

  test("graphql: an enterprise base URL maps to /api/graphql; errors without data are upstream", async () => {
    const ctx = createTestSourceCtx({ fetch: async () => json({ errors: [{ message: "bad field" }] }) });
    const conn = testConnection("github", { baseUrl: "https://ghe.test/api/v3" });
    await expect(githubGraphql(ctx, conn, "query { w }", {})).rejects.toMatchObject({ code: "source-upstream", detail: "bad field" });
    expect(ctx.requests[0]?.url).toBe("https://ghe.test/api/graphql");
  });

  test("a 429 becomes rate-limited with its wait", async () => {
    const ctx = createTestSourceCtx({ fetch: async () => new Response("", { status: 429, headers: { "retry-after": "30" } }) });
    await expect(githubGraphql(ctx, testConnection("github"), "query { z }", {})).rejects.toMatchObject({ code: "source-rate-limited", params: { retryAfterMs: 30_000 } });
  });

  test("rest: ETag is sent back and a 304 returns the cached body", async () => {
    let n = 0;
    const ctx = createTestSourceCtx({
      fetch: async (_url, init) => {
        n++;
        const sent = (init?.headers as Record<string, string>)["If-None-Match"];
        if (sent === '"e1"') return new Response(null, { status: 304 });
        return json({ n }, { headers: { etag: '"e1"' } });
      },
    });
    const conn = testConnection("github");
    expect(await githubRest(ctx, conn, "repos/a/b")).toEqual({ n: 1 });
    expect(await githubRest(ctx, conn, "repos/a/b")).toEqual({ n: 1 });
    expect(ctx.requests[0]?.url).toBe("https://github.test/repos/a/b");
    expect(n).toBe(2);
  });
});

function testConnectionOther(conn: ReturnType<typeof testConnection>) {
  return { ...conn, token: "other" };
}

describe("needRepo", () => {
  test("owner/name or an error", () => {
    expect(needRepo(" a/b ")).toBe("a/b");
    expect(() => needRepo("nope")).toThrow("Set a repository as owner/name.");
    try {
      needRepo("");
    } catch (e) {
      expect((e as { code: string }).code).toBe("source-not-configured");
    }
  });
});

describe("kinds and sources", () => {
  test("kinds and sources are declared", () => {
    const kinds = githubListKinds();
    expect(kinds.map((k) => k.id)).toEqual(["github-prs", "github-pr-query", "github-issues"]);
    expect(kinds.every((k) => k.category === "github" && k.size.minW === 2 && k.size.minH === 6)).toBe(true);
    const sources = githubListSources();
    expect(sources.map((s) => s.id)).toEqual(["github-prs", "github-pr-query", "github-issues"]);
    for (const s of sources) expect(s).toMatchObject({ connections: ["github"], settings: ["dashboard.github"], notifies: true });
    const prs = cleanConfig(sources[0]!.fields, {});
    expect(prs).toMatchObject({ mode: "mine", max: 15, notify: true, rcLabel: [] });
    expect(cleanConfig(kinds[2]!.fields, {})).toMatchObject({ mode: "assigned", notify: false, columns: ["repo", "labels", "updated"] });
    expect(cleanConfig(sources[1]!.fields, {})).toMatchObject({ query: "is:open review-requested:@me" });
  });

  test("ttl function: 60 s while a PR check is pending, else 5 min", () => {
    for (const s of githubListSources()) {
      const ttl = s.ttl as (c: unknown, d: unknown) => number;
      expect(ttl({}, { items: [{ ci: "pending" }] })).toBe(60_000);
      expect(ttl({}, { items: [{ ci: "pass" }] })).toBe(300_000);
      expect(ttl({}, undefined)).toBe(300_000);
    }
  });
});

const node = (n: number, ci: string, over: Record<string, unknown> = {}) => ({
  number: n,
  url: `https://github.test/o/r/pull/${n}`,
  title: `ABC-${n} change`,
  state: "OPEN",
  headRefName: "feat",
  baseRefName: "main",
  repository: { nameWithOwner: "o/r" },
  author: { login: "me" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: ci, contexts: { nodes: [{ __typename: "CheckRun", name: "build", status: ci === "PENDING" ? "IN_PROGRESS" : "COMPLETED", conclusion: ci === "SUCCESS" ? "SUCCESS" : null }] } } } }] },
  ...over,
});

function prFetch(nodes: unknown[], rate = { remaining: 4000, limit: 5000 }, rules: unknown[] = []) {
  return async (url: string) => {
    if (url.endsWith("/graphql")) return json({ data: { search: { issueCount: nodes.length, nodes }, rateLimit: rate } });
    if (url.includes("/rules/branches/")) return json(rules);
    throw new Error(`Unexpected request: ${url}`);
  };
}

describe("github-prs fetch", () => {
  const prsConfig = { mode: "mine", repo: "", query: "", max: 15, ticketPattern: "[A-Z]+-\\d+" };

  test("maps items, asks for rateLimit, reads required contexts once and uses the policy setting", async () => {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }, { context: "gate: main" }] } }];
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      settings: { github: { ...TEST_SETTINGS.github, policyCheckPattern: "gate" } },
      fetch: prFetch([node(1, "SUCCESS")], undefined, rules),
    });
    const src = githubListSources()[0]!;
    const data = await src.fetch!(prsConfig, ctx);
    expect(data.items[0]).toMatchObject({ ci: "policy", ticket: "ABC-1", linked: true });
    expect(data.nextRefreshMs).toBeUndefined();
    const gql = ctx.requests.find((r) => r.url.endsWith("/graphql"))!;
    expect(String(gql.init?.body)).toContain("rateLimit { remaining limit }");
    await src.fetch!(prsConfig, ctx);
    expect(ctx.requests.filter((r) => r.url.includes("/rules/branches/main"))).toHaveLength(1);
  });

  test("without the pattern the unreported required context is a running check", async () => {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }, { context: "gate: main" }] } }];
    const ctx = createTestSourceCtx({ connections: { github: testConnection("github") }, fetch: prFetch([node(1, "SUCCESS")], undefined, rules) });
    const data = await githubListSources()[0]!.fetch!(prsConfig, ctx);
    expect(data.items[0].ci).toBe("pending");
  });

  test("a failing rules call gives an empty list", async () => {
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      fetch: async (url) => (url.endsWith("/graphql") ? json({ data: { search: { nodes: [node(1, "SUCCESS")] } } }) : new Response("", { status: 404 })),
    });
    const data = await githubListSources()[0]!.fetch!(prsConfig, ctx);
    expect(data.items[0].ci).toBe("pass");
  });

  test("a rate-limited rules call holds the next poll", async () => {
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      fetch: async (url) => (url.endsWith("/graphql") ? json({ data: { search: { nodes: [node(1, "SUCCESS")] } } }) : new Response("", { status: 429, headers: { "retry-after": "90" } })),
    });
    const data = await githubListSources()[0]!.fetch!(prsConfig, ctx);
    expect(data.items).toHaveLength(1);
    expect(ctx.holds).toEqual([90_000]);
  });

  test("nextRefreshMs only under rate pressure", async () => {
    const ctx = createTestSourceCtx({ connections: { github: testConnection("github") }, fetch: prFetch([node(1, "SUCCESS")], { remaining: 10, limit: 5000 }) });
    const data = await githubListSources()[0]!.fetch!(prsConfig, ctx);
    expect(data.nextRefreshMs).toBe(600_000);
  });

  test("pr-query forces the custom mode; no usable query is not-configured", async () => {
    const ctx = createTestSourceCtx({ connections: { github: testConnection("github") }, fetch: prFetch([]) });
    const [, prQuery, issues] = githubListSources();
    await prQuery!.fetch!({ ...prsConfig, mode: "mine", query: "is:open org:x" }, ctx);
    expect(JSON.parse(String(ctx.requests[0]?.init?.body)).variables.q).toBe("is:pr is:open org:x");
    await expect(prQuery!.fetch!({ ...prsConfig, query: "" }, ctx)).rejects.toMatchObject({ code: "source-not-configured", message: "The pull request search is not set up." });
    await expect(issues!.fetch!({ ...prsConfig, mode: "custom", query: "" }, ctx)).rejects.toMatchObject({ code: "source-not-configured", message: "The issue search is not set up." });
  });

  test("toasts: first call records, then new and changed PRs with their url", async () => {
    let list = [node(1, "PENDING")];
    const ctx = createTestSourceCtx({ connections: { github: testConnection("github") }, fetch: (u) => prFetch(list)(u) });
    const src = githubListSources()[0]!;
    await src.fetch!(prsConfig, ctx);
    expect(ctx.toasts).toEqual([]);
    resetGithubClient();
    list = [node(1, "SUCCESS"), node(2, "PENDING")];
    await src.fetch!(prsConfig, ctx);
    const titles = ctx.toasts.map((t) => t.title).sort();
    expect(titles).toEqual(["Pull requests - New PR added", "Pull requests - Passed"]);
    expect(ctx.toasts.every((t) => t.url?.startsWith("https://github.test/o/r/pull/"))).toBe(true);
    expect(ctx.toasts.every((t) => t.scope === "panel:github-prs")).toBe(true);
  });

  test("issues toast line", async () => {
    const issue = (state: string) => ({ number: 4, url: "https://github.test/o/r/issues/4", title: "Broken", state, repository: { nameWithOwner: "o/r" } });
    let list = [issue("OPEN")];
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      fetch: async () => json({ data: { search: { nodes: list } } }),
    });
    const src = githubListSources()[2]!;
    const cfg = { mode: "assigned", repo: "", query: "", max: 15 };
    await src.fetch!(cfg, ctx);
    resetGithubClient();
    list = [issue("CLOSED")];
    await src.fetch!(cfg, ctx);
    expect(ctx.toasts).toMatchObject([{ title: "Issues", body: "o/r#4 Broken (closed)" }]);
  });

  test("fetchPrItem: one PR, undefined when missing", async () => {
    const ctx = createTestSourceCtx({
      connections: { github: testConnection("github") },
      fetch: async (url, init) => {
        if (url.endsWith("/graphql")) {
          const p = JSON.parse(String(init?.body)).variables.p;
          return json({ data: { repository: { pullRequest: p === 7 ? node(7, "SUCCESS") : null } } });
        }
        return json([]);
      },
    });
    const conn = await ctx.connection("github");
    expect(await fetchPrItem(ctx, conn, "o/r", 7, "")).toMatchObject({ number: 7, ci: "pass", ticket: "ABC-7" });
    expect(await fetchPrItem(ctx, conn, "o/r", 8, "")).toBeUndefined();
  });
});
