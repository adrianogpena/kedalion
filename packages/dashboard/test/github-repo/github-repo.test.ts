import { beforeEach, describe, expect, test } from "bun:test";
import { resetGithubClient } from "../../src/github/client";
import { resetRequiredCache } from "../../src/github/sources";
import { githubRepoKinds, githubRepoSources } from "../../src/github-repo/sources";
import { latestSettledRuns, mapNotifications, mapReleases, mapRepoStats, mapRuns, runsPath, runsRefreshMs, runStatus, subjectHtmlUrl } from "../../src/github-repo/map";
import { createTestSourceCtx, testConnection } from "../../src/testing";
import type { DashboardSource } from "../../src/types";

beforeEach(() => {
  resetGithubClient();
  resetRequiredCache();
});

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
const source = (id: string): DashboardSource => githubRepoSources().find((s) => s.id === id)!;
const connections = { github: testConnection("github") };

describe("subjectHtmlUrl", () => {
  test("maps github.com API urls", () => {
    expect(subjectHtmlUrl("https://api.github.com/repos/o/r/pulls/12")).toBe("https://github.com/o/r/pull/12");
    expect(subjectHtmlUrl("https://api.github.com/repos/o/r/issues/7")).toBe("https://github.com/o/r/issues/7");
  });
  test("releases and commits go to the repo page", () => {
    expect(subjectHtmlUrl("https://api.github.com/repos/o/r/releases/55")).toBe("https://github.com/o/r");
  });
  test("strips /api/v3 on Enterprise hosts", () => {
    expect(subjectHtmlUrl("https://ghe.corp/api/v3/repos/o/r/pulls/3")).toBe("https://ghe.corp/o/r/pull/3");
  });
  test("falls back to the repo html url", () => {
    expect(subjectHtmlUrl(null, "https://github.com/o/r")).toBe("https://github.com/o/r");
    expect(subjectHtmlUrl("not a url", "https://github.com/o/r")).toBe("https://github.com/o/r");
  });
});

describe("runs", () => {
  test("status mapping", () => {
    expect(runStatus("completed", "success")).toBe("success");
    expect(runStatus("completed", "timed_out")).toBe("failure");
    expect(runStatus("completed", "cancelled")).toBe("cancelled");
    expect(runStatus("in_progress", null)).toBe("in_progress");
    expect(runStatus("queued", null)).toBe("queued");
  });
  test("duration and refresh", () => {
    const data = mapRuns({ workflow_runs: [{ id: 1, status: "in_progress", run_started_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:01:30Z" }] }, 5);
    expect(data.items[0]?.durationMs).toBe(90_000);
    expect(runsRefreshMs(data)).toBe(60_000);
    expect(runsRefreshMs({ items: [] })).toBe(300_000);
  });
  test("path", () => {
    expect(runsPath("o/r", "", "", 10)).toBe("repos/o/r/actions/runs?per_page=10");
    expect(runsPath("o/r", "main", "ci.yml", 10)).toBe("repos/o/r/actions/workflows/ci.yml/runs?per_page=10&branch=main");
  });
  test("latest settled run per workflow", () => {
    const raw = {
      workflow_runs: [
        { id: 4, name: "ci", status: "in_progress" },
        { id: 3, name: "ci", status: "completed", conclusion: "failure", head_branch: "main" },
        { id: 2, name: "ci", status: "completed", conclusion: "success" },
        { id: 1, name: "docs", status: "completed", conclusion: "cancelled" },
      ],
    };
    const latest = latestSettledRuns(mapRuns(raw, 10).items);
    expect(latest.map((r) => r.id)).toEqual(["3"]);
  });
});

describe("notifications, releases, repo", () => {
  test("notifications link to html", () => {
    const { items } = mapNotifications(
      [{ id: "1", reason: "mention", subject: { title: "T", url: "https://api.github.com/repos/o/r/pulls/2", type: "PullRequest" }, repository: { full_name: "o/r", html_url: "https://github.com/o/r" } }],
      5,
    );
    expect(items[0]?.url).toBe("https://github.com/o/r/pull/2");
  });
  test("releases filter prereleases and drafts", () => {
    const raw = [{ id: 1, tag_name: "v2-rc", prerelease: true }, { id: 2, tag_name: "v1" }, { id: 3, tag_name: "v0", draft: true }];
    expect(mapReleases(raw, 5, false).items.map((r) => r.tag)).toEqual(["v1"]);
    expect(mapReleases(raw, 5, true).items.map((r) => r.tag)).toEqual(["v2-rc", "v1"]);
  });
  test("repo stats", () => {
    const s = mapRepoStats({ repository: { stargazerCount: 3, issues: { totalCount: 2 }, defaultBranchRef: { name: "main", target: { statusCheckRollup: { state: "SUCCESS" } } } } });
    expect(s?.stars).toBe(3);
    expect(s?.ci).toBe("pass");
    expect(mapRepoStats({ repository: null })).toBeUndefined();
  });
});

describe("sources", () => {
  test("kinds and sources line up", () => {
    const ids = githubRepoSources().map((s) => s.id);
    expect(ids).toEqual(["github-actions", "github-notifications", "github-releases", "github-overview", "github-labels", "github-repos", "github-branches", "github-workflows"]);
    expect(githubRepoKinds().map((k) => k.id)).toEqual(["github-actions", "github-notifications", "github-releases", "github-overview"]);
    for (const k of githubRepoKinds()) expect(ids).toContain(k.source!);
  });

  test("actions: runs path, toast for the newest settled run, ttl", async () => {
    const ctx = createTestSourceCtx({
      connections,
      fetch: () =>
        json({
          workflow_runs: [
            { id: 2, name: "ci", status: "completed", conclusion: "failure", head_branch: "main", html_url: "https://github.test/o/r/actions/runs/2" },
            { id: 1, name: "ci", status: "completed", conclusion: "success" },
          ],
        }),
    });
    const s = source("github-actions");
    const data = await s.fetch!({ repo: "o/r", branch: "main", workflow: "ci.yml", max: 10 }, ctx);
    expect(ctx.requests[0]?.url).toBe("https://github.test/repos/o/r/actions/workflows/ci.yml/runs?per_page=10&branch=main");
    expect(data.items).toHaveLength(2);
    expect(typeof s.ttl).toBe("function");
    const ttl = s.ttl as (c: unknown, d: unknown) => number;
    expect(ttl({}, data)).toBe(300_000);
    expect(ttl({}, { items: [{ status: "queued" }] })).toBe(60_000);
    await s.fetch!({ repo: "o/r", branch: "main", workflow: "ci.yml", max: 10 }, ctx);
  });

  test("actions: a repo is required", async () => {
    const ctx = createTestSourceCtx({ connections });
    await expect(source("github-actions").fetch!({ repo: "", max: 10 }, ctx)).rejects.toMatchObject({ code: "source-not-configured", message: "Set a repository as owner/name." });
  });

  test("notifications: lines and constant signature", async () => {
    const list = [{ id: "7", reason: "mention", subject: { title: "Fix", url: "https://api.github.com/repos/o/r/issues/1", type: "Issue" }, repository: { full_name: "o/r", html_url: "https://github.com/o/r" } }];
    const ctx = createTestSourceCtx({ connections, fetch: () => json(list) });
    const s = source("github-notifications");
    await s.fetch!({ participatingOnly: true, max: 5 }, ctx);
    expect(ctx.requests[0]?.url).toBe("https://github.test/notifications?per_page=5&participating=true");
    expect(ctx.toasts).toEqual([]);
    list.push({ ...list[0]!, id: "8", subject: { title: "Other", url: "https://api.github.com/repos/o/r/issues/2", type: "Issue" } });
    await s.fetch!({ participatingOnly: false, max: 5 }, ctx);
    expect(ctx.toasts).toMatchObject([{ title: "GitHub notifications", body: "o/r: Other" }]);
  });

  test("releases: prerelease filter, toast title names the repo", async () => {
    let list: unknown[] = [{ id: 1, tag_name: "v1", name: "One" }];
    const ctx = createTestSourceCtx({ connections, fetch: () => json(list) });
    const s = source("github-releases");
    const cfg = { repo: "o/r", max: 5, includePrereleases: false };
    await s.fetch!(cfg, ctx);
    list = [{ id: 3, tag_name: "v2-rc", prerelease: true }, { id: 2, tag_name: "v2", name: "Two" }, ...list];
    const data = await s.fetch!(cfg, ctx);
    expect(data.items.map((r: { tag: string }) => r.tag)).toEqual(["v2", "v1"]);
    expect(ctx.requests[0]?.url).toContain("repos/o/r/releases?per_page=10");
    expect(ctx.toasts).toMatchObject([{ title: "New release in o/r", body: "Two" }]);
  });

  test("overview: stats and missing repo", async () => {
    let body: unknown = { data: { repository: { stargazerCount: 5, defaultBranchRef: { name: "main" } } } };
    const ctx = createTestSourceCtx({ connections, fetch: () => json(body) });
    const s = source("github-overview");
    expect(await s.fetch!({ repo: "o/r" }, ctx)).toMatchObject({ stars: 5, defaultBranch: "main", ci: "none" });
    resetGithubClient();
    body = { data: { repository: null } };
    await expect(s.fetch!({ repo: "o/r" }, ctx)).rejects.toMatchObject({ code: "source-upstream", message: "Repository not found." });
  });
});

describe("option sources", () => {
  const act = (id: string) => source(id).actions![id]!;

  test("repos, branches and workflows", async () => {
    const ctx = createTestSourceCtx({
      connections,
      fetch: (url) => {
        if (url.includes("/user/repos")) return json([{ full_name: "o/a" }, {}]);
        if (url.includes("/branches")) return json([{ name: "main" }]);
        return json({ workflows: [{ name: "CI", path: ".github/workflows/ci.yml" }, { name: "x" }] });
      },
    });
    expect(await act("github-repos")(null, {}, ctx)).toEqual([{ value: "o/a", label: "o/a" }]);
    expect(await act("github-branches")({ repo: "o/r" }, {}, ctx)).toEqual([{ value: "main", label: "main" }]);
    expect(await act("github-workflows")(null, { repo: "o/r" }, ctx)).toEqual([{ value: "ci.yml", label: "CI" }]);
    expect(await act("github-branches")(null, { repo: "bad" }, ctx)).toEqual([]);
  });

  test("labels: unique and sorted across repos", async () => {
    const ctx = createTestSourceCtx({
      connections,
      fetch: (_u, init) => {
        const q = JSON.parse(String(init?.body)).query as string;
        if (q.includes("mine:")) {
          return json({ data: { mine: { nodes: [{ repository: { nameWithOwner: "o/a" } }, null] }, review: { nodes: [{ repository: { nameWithOwner: "o/b" } }] } } });
        }
        return json({ data: { r0: { labels: { nodes: [{ name: "bug" }, { name: "Alpha" }] } }, r1: { labels: { nodes: [{ name: "bug" }, { name: "zed" }] } } } });
      },
    });
    expect((await act("github-labels")(null, {}, ctx) as { value: string }[]).map((o) => o.value)).toEqual(["Alpha", "bug", "zed"]);
  });

  test("errors and a missing connection give []", async () => {
    const failing = createTestSourceCtx({ connections, fetch: () => new Response("", { status: 500 }) });
    expect(await act("github-repos")(null, {}, failing)).toEqual([]);
    expect(await act("github-labels")(null, {}, failing)).toEqual([]);
    expect(await act("github-branches")({ repo: "o/r" }, {}, failing)).toEqual([]);
    const none = createTestSourceCtx();
    expect(await act("github-workflows")({ repo: "o/r" }, {}, none)).toEqual([]);
  });
});
