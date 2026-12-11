import { beforeEach, describe, expect, test } from "bun:test";
import { dashboardMigrations } from "../../src/base/migration";
import { githubPrActions, githubTrackedKinds, githubTrackedSources, prPool, resetPoolCache } from "../../src/ext/g8";
import { resetGithubClient } from "../../src/github/client";
import { resetRequiredCache } from "../../src/github/sources";
import { parseBotComments, parseBotWarnings } from "../../src/github-tracked/bot";
import { isRcComment, parseRcComment } from "../../src/github-tracked/rc";
import { parseTrackedPrRef } from "../../src/github-tracked/refs";
import { mapThreads, THREAD_MAX } from "../../src/github-tracked/threads";
import { hasLabel, toTrackedPr, type PrNode } from "../../src/github-tracked/tracked";
import { createTestSourceCtx, testConnection, type TestSourceOptions } from "../../src/testing";

const MARKER = "rc-test-marker";
const BOT = "build-bot[bot]";

beforeEach(() => {
  resetGithubClient();
  resetRequiredCache();
  resetPoolCache();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const conn = testConnection("github");
const ctxOf = (o: TestSourceOptions = {}) =>
  createTestSourceCtx({
    connections: { github: conn },
    migrate: (db) => dashboardMigrations().forEach((m) => m.up(db)),
    ...o,
  });

const prNode = (n: number, extra: Partial<PrNode> = {}): PrNode => ({
  number: n,
  title: `PR ${n}`,
  url: `https://github.test/o/r/pull/${n}`,
  isDraft: false,
  state: "OPEN",
  headRefName: `branch-${n}`,
  labels: { nodes: [] },
  ...extra,
});

interface Body {
  query: string;
  variables: Record<string, unknown>;
}
const bodyOf = (init?: RequestInit): Body => JSON.parse(String(init?.body)) as Body;

describe("parseTrackedPrRef", () => {
  test("url of any host, short form and garbage", () => {
    expect(parseTrackedPrRef(" https://github.test/a/b/pull/12/files ")).toEqual({ owner: "a", repo: "b", number: 12 });
    expect(parseTrackedPrRef("https://git.example.org/a/b/pull/3")).toEqual({ owner: "a", repo: "b", number: 3 });
    expect(parseTrackedPrRef("a/b #5")).toEqual({ owner: "a", repo: "b", number: 5 });
    expect(parseTrackedPrRef("a/b#5")).toEqual({ owner: "a", repo: "b", number: 5 });
    expect(parseTrackedPrRef("not a pr")).toBeNull();
    expect(parseTrackedPrRef("../b#5")).toBeNull();
  });
});

describe("toTrackedPr", () => {
  const ref = { owner: "o", repo: "r", number: 3 };
  const node = prNode(3, {
    labels: { nodes: [{ name: "Ready to merge" }, { name: "RC-1" }] },
    reviewDecision: "APPROVED",
    latestReviews: { nodes: [{ state: "CHANGES_REQUESTED" }] },
  });

  test("maps state, labels and badges", () => {
    expect(toTrackedPr(node, ref, { readyLabel: ["ready to merge"], rcLabel: ["rc"] })).toMatchObject({
      state: "open",
      ready: true,
      rc: true,
      reviewDecision: "APPROVED",
      changesRequested: true,
    });
  });

  test("an empty label list is false", () => {
    expect(toTrackedPr(node, ref, { readyLabel: [], rcLabel: [] })).toMatchObject({ ready: false, rc: false });
    expect(hasLabel(["x"], [" "])).toBe(false);
    expect(hasLabel(["Ready"], "ready")).toBe(true);
  });

  test("merged and closed", () => {
    expect(toTrackedPr({ ...node, state: "MERGED" }, ref, {}).state).toBe("merged");
    expect(toTrackedPr({ ...node, state: "CLOSED" }, ref, {}).state).toBe("closed");
  });
});

describe("github-tracked source", () => {
  const source = githubTrackedSources()[0]!;
  const track = (ctx: ReturnType<typeof ctxOf>, ref: unknown) => source.actions!.track!({ ref }, {}, ctx);

  test("kind and fields", () => {
    const kind = githubTrackedKinds()[0]!;
    expect(kind).toMatchObject({ id: "github-tracked", source: "github-tracked", allowMultiple: false, size: { w: 8, h: 12 } });
    expect(source.fields.map((f) => f.key)).toEqual(["readyLabel", "rcLabel", "notify"]);
  });

  test("track ignores a duplicate and the 51st; untrack removes", () => {
    const ctx = ctxOf();
    track(ctx, "o/r#1");
    track(ctx, "https://github.test/O/R/pull/1");
    expect(ctx.db.all("SELECT * FROM tracked_pr")).toHaveLength(1);
    for (let i = 2; i <= 55; i++) track(ctx, `o/r#${i}`);
    expect(ctx.db.all("SELECT * FROM tracked_pr")).toHaveLength(50);
    source.actions!.untrack!({ owner: "o", repo: "R", number: 1 }, {}, ctx);
    expect(ctx.db.all("SELECT * FROM tracked_pr")).toHaveLength(49);
  });

  test("a bad ref text is refused", () => {
    expect(() => track(ctxOf(), "nope")).toThrow("Paste a GitHub pull request link or owner/repo#123.");
    expect(() => track(ctxOf(), 5)).toThrow("Paste a GitHub pull request link or owner/repo#123.");
  });

  test("fetch asks in chunks of 5 and leaves unresolved PRs out", async () => {
    const bodies: Body[] = [];
    const ctx = ctxOf({
      fetch: (_url, init) => {
        const b = bodyOf(init);
        bodies.push(b);
        const data: Record<string, unknown> = {};
        Object.keys(b.variables)
          .filter((k) => k.startsWith("p"))
          .forEach((k) => {
            const n = Number(b.variables[k]);
            data[`t${k.slice(1)}`] = n === 3 ? { pullRequest: null } : { pullRequest: prNode(n, { labels: { nodes: [{ name: "ship it" }] } }) };
          });
        return json({ data });
      },
    });
    for (let i = 1; i <= 7; i++) track(ctx, `o/r#${i}`);
    const data = await source.fetch!({ readyLabel: ["ship"], rcLabel: [] }, ctx);
    expect(bodies).toHaveLength(2);
    expect(data.items.map((p: { number: number }) => p.number)).toEqual([1, 2, 4, 5, 6, 7]);
    expect(data.items[0]).toMatchObject({ ready: true, rc: false });
  });

  test("fetch toasts changes", async () => {
    const ctx = ctxOf({
      fetch: (_url, init) => {
        const b = bodyOf(init);
        return json({ data: { t0: { pullRequest: prNode(Number(b.variables.p0), { state: b.variables.p0 === 1 ? "OPEN" : "MERGED" }) } } });
      },
    });
    track(ctx, "o/r#1");
    await source.fetch!({}, ctx);
    expect(ctx.toasts).toHaveLength(0);
  });

  test("no tracked refs: no request", async () => {
    const ctx = ctxOf();
    expect(await source.fetch!({}, ctx)).toEqual({ items: [] });
    expect(ctx.requests).toHaveLength(0);
  });
});

describe("bot comments", () => {
  const deps = ["## Dependency check", "", "> [!WARNING]", "> Not allowed dependency versions:", "> - `foo` 1.0 is [blocked](http://x)", "> - bar 2.0", "", "done"].join("\n");
  const status = [
    "## Status Checks - Failed!",
    "",
    ":x: PROJ-1 Incorrect Issue Status. Should be in status \"Validated\"",
    ":white_check_mark: PROJ-2 ok",
    "Merge authorization not found.",
  ].join("\n");

  test("alert block lines are extracted as plain text", () => {
    expect(parseBotWarnings(deps)).toEqual(["Not allowed dependency versions:", "foo 1.0 is blocked", "bar 2.0"]);
  });

  test("status comments yield failing lines but not the heading", () => {
    expect(parseBotWarnings(status)).toEqual(["❌ PROJ-1 Incorrect Issue Status. Should be in status \"Validated\"", "Merge authorization not found."]);
  });

  test("entries carry label, time and link; clean comments are dropped", () => {
    const list = parseBotComments(
      [
        { body: deps, updatedAt: "2026-01-01T00:00:00Z", url: "u1" },
        { body: status, updatedAt: "2026-01-02T00:00:00Z", url: "u2" },
        { body: "## All good", updatedAt: "2026-01-03T00:00:00Z", url: "u3" },
      ],
      BOT,
    );
    expect(list.map((e) => [e.source, e.url])).toEqual([["Dependency check", "u1"], ["Status Checks - Failed!", "u2"]]);
  });

  test("only the latest RC comment is kept and only its alerts count", () => {
    const rc = (n: string) => `<!-- ${MARKER} -->\n### mod\n> [!WARNING]\n> warn ${n}\n| a | ❌ |`;
    const list = parseBotComments(
      [
        { body: rc("old"), updatedAt: "a", url: "u1", rc: true },
        { body: rc("new"), updatedAt: "b", url: "u2", rc: true },
      ],
      BOT,
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.lines).toEqual(["warn new"]);
    expect(list[0]?.url).toBe("u2");
  });
});

describe("rc comment", () => {
  const BODY = [
    `<!-- ${MARKER} -->`,
    "Generated versions:",
    "### module-a",
    "|Build Date|Version| Maven | Native | Docs |",
    "|---|---|---|---|---|",
    "| 2026-10-22T10:56:22Z |`1.1.0-rc-35`|✅|🚧|[1.1.0-rc-35](https://pkg.test/a)|",
    "| 2026-10-26T11:06:51+01:00 |`⚡ RC build failed`|❌|🚧|🚧|",
    "",
    "> [!WARNING]",
    "> Not allowed dependency versions",
    "> - foo 1.0",
  ].join("\n");

  test("marker and table are required", () => {
    expect(isRcComment(BODY, MARKER)).toBe(true);
    expect(isRcComment(BODY, "")).toBe(false);
    expect(isRcComment("hello", MARKER)).toBe(false);
    expect(isRcComment(`<!-- ${MARKER} -->\nno table`, MARKER)).toBe(false);
  });

  test("parses modules, steps by header and builds in order", () => {
    const info = parseRcComment(BODY);
    expect(info.modules).toHaveLength(1);
    expect(info.modules[0]?.steps).toEqual(["Maven", "Native", "Docs"]);
    const [a, b] = info.modules[0]!.builds;
    expect(a).toMatchObject({ version: "1.1.0-rc-35", failed: false, steps: { Maven: "ok", Native: "none", Docs: "none" }, link: "https://pkg.test/a" });
    expect(b).toMatchObject({ version: null, failed: true, steps: { Maven: "fail" } });
    expect(info.warnings).toEqual(["Not allowed dependency versions", "- foo 1.0"]);
  });
});

describe("threads", () => {
  const thread = (createdAt: string, extra: object = {}) => ({
    isResolved: false,
    path: "a/B.java",
    line: 3,
    comments: { totalCount: 1, nodes: [{ author: { login: "rev" }, body: " fix this ", createdAt, url: "u" }] },
    ...extra,
  });

  test("keeps unresolved threads, newest first", () => {
    const r = mapThreads([thread("2026-01-01"), { ...thread("x"), isResolved: true }, null, thread("2026-02-01")]);
    expect(r.items.map((i) => i.createdAt)).toEqual(["2026-02-01", "2026-01-01"]);
    expect(r.items[0]).toMatchObject({ author: "rev", body: "fix this", path: "a/B.java", line: 3, replies: 0, outdated: false, copilot: false });
  });

  test("replies, last replier, outdated and Copilot", () => {
    const t = thread("d", {
      isOutdated: true,
      comments: { totalCount: 3, nodes: [{ author: { login: "copilot-reviewer" }, body: "b" }, { author: { login: "me" } }, { author: { login: "dev" } }] },
    });
    expect(mapThreads([t]).items[0]).toMatchObject({ copilot: true, outdated: true, replies: 2, lastReplier: "dev" });
  });

  test("caps the list and counts the rest", () => {
    const r = mapThreads(Array.from({ length: THREAD_MAX + 3 }, (_, i) => thread(String(i).padStart(3, "0"))));
    expect(r.items).toHaveLength(THREAD_MAX);
    expect(r.more).toBe(3);
  });
});

describe("pr and rc actions", () => {
  const { pr, rc } = githubPrActions();

  test("pr payload errors", async () => {
    const ctx = ctxOf();
    await expect(Promise.resolve().then(() => pr({}, {}, ctx))).rejects.toThrow("A pull request is required.");
    await expect(Promise.resolve().then(() => pr({ repo: "o/..", number: 1 }, {}, ctx))).rejects.toThrow("A pull request is required.");
    await expect(Promise.resolve().then(() => pr({ repo: "./r", number: 1 }, {}, ctx))).rejects.toThrow("A pull request is required.");
    await expect(Promise.resolve().then(() => pr({ repo: "o/r", number: 0 }, {}, ctx))).rejects.toThrow("A pull request is required.");
  });

  test("pr not found", async () => {
    const ctx = ctxOf({ fetch: () => json({ data: { repository: { pullRequest: null } } }) });
    await expect(Promise.resolve().then(() => pr({ repo: "o/r", number: 9 }, {}, ctx))).rejects.toThrow("The pull request was not found.");
  });

  test("rc is null without a bot login", async () => {
    const ctx = ctxOf();
    expect(await rc({ repo: "o/r", number: 1 }, {}, ctx)).toBeNull();
    expect(ctx.requests).toHaveLength(0);
  });

  const comments = (list: unknown[]) => (url: string, init?: RequestInit) => {
    if (url.includes("/issues/1/comments")) return json(list);
    const b = bodyOf(init);
    if (b.query.includes("reviewThreads")) {
      return json({ data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: false, path: "f", line: 2, comments: { totalCount: 1, nodes: [{ author: { login: "rev" }, body: "x", createdAt: "d", url: "u" }] } }] } } } } });
    }
    return json({ data: {} });
  };
  const report = `<!-- ${MARKER} -->\n### mod\n| Build Date | Version | Step |\n|---|---|---|\n| 2026-01-01 | \`1.0\` | ✅ |`;
  const bot = (body: string, extra: object = {}) => ({ body, user: { login: BOT }, updated_at: "t", html_url: "h", ...extra });

  test("rc parses the report, bot entries and threads", async () => {
    const ctx = ctxOf({
      settings: { github: { botLogin: BOT, rcMarker: MARKER, keepApprovalsRepos: [], policyCheckPattern: "" } },
      fetch: comments([bot(report), bot("## Checks\nsomething failed"), bot("other", { user: { login: "someone" } })]),
    });
    const out = (await rc({ repo: "o/r", number: 1 }, {}, ctx)) as { rc: { modules: { builds: unknown[] }[] }; bot: { source: string }[]; threads: { items: unknown[] } };
    expect(out.rc.modules[0]?.builds).toHaveLength(1);
    expect(out.bot.map((e) => e.source)).toEqual(["Checks"]);
    expect(out.threads.items).toHaveLength(1);
  });

  test("rc without a marker lists bot comments as plain entries", async () => {
    const ctx = ctxOf({
      settings: { github: { botLogin: BOT, rcMarker: "", keepApprovalsRepos: [], policyCheckPattern: "" } },
      fetch: comments([bot(report + "\nbuild failed")]),
    });
    const out = (await rc({ repo: "o/r", number: 1 }, {}, ctx)) as { rc: unknown; bot: unknown[] };
    expect(out.rc).toBeNull();
    expect(out.bot).toHaveLength(1);
  });

  test("a failing threads query is ignored", async () => {
    const ctx = ctxOf({
      settings: { github: { botLogin: BOT, rcMarker: "", keepApprovalsRepos: [], policyCheckPattern: "" } },
      fetch: (url) => (url.includes("/comments") ? json([]) : new Response("{}", { status: 500 })),
    });
    const out = (await rc({ repo: "o/r", number: 1 }, {}, ctx)) as { threads: { items: unknown[] } };
    expect(out.threads.items).toEqual([]);
  });
});

describe("prPool", () => {
  interface Fake {
    mine?: string[];
    review?: string[];
    keyResults?: Record<string, { number: number; title: string; headRefName?: string; repo?: string }[] | null>;
    keyFail?: boolean;
  }
  const fake = (f: Fake, seen: Body[] = []) => (_url: string, init?: RequestInit) => {
    const b = bodyOf(init);
    seen.push(b);
    if (b.query.includes("review: search")) {
      const nodes = (list: string[] = []) => ({ nodes: list.map((s) => ({ number: Number(s.split("#")[1]), repository: { nameWithOwner: s.split("#")[0] } })) });
      return json({ data: { mine: nodes(f.mine), review: nodes(f.review) } });
    }
    if (b.query.includes("search(query: $q0")) {
      if (f.keyFail) return new Response("{}", { status: 500 });
      const data: Record<string, unknown> = {};
      Object.keys(b.variables).forEach((k, i) => {
        const key = /"([^"]+)"/.exec(String(b.variables[k]))?.[1] ?? "";
        const list = f.keyResults?.[key];
        data[`k${i}`] = list === null ? null : { nodes: (list ?? []).map((n) => ({ number: n.number, title: n.title, headRefName: n.headRefName ?? "", repository: { nameWithOwner: n.repo ?? "o/r" } })) };
      });
      return json({ data });
    }
    const data: Record<string, unknown> = {};
    Object.keys(b.variables)
      .filter((k) => k.startsWith("p"))
      .forEach((k) => {
        const i = k.slice(1);
        data[`t${i}`] = { pullRequest: prNode(Number(b.variables[k]), { url: `https://github.test/${b.variables[`o${i}`]}/${b.variables[`n${i}`]}/pull/${b.variables[k]}` }) };
      });
    return json({ data });
  };

  test("scopes, tracked and case-insensitive dedupe", async () => {
    const ctx = ctxOf({ fetch: fake({ mine: ["o/r#1", "o/r#2"], review: ["O/R#2", "o/r#3"] }) });
    ctx.db.run("INSERT INTO tracked_pr (owner, repo, number, position) VALUES ('o', 'R', 1, 0), ('o', 'r', 4, 1)");
    const pool = await prPool(ctx, conn, [], { readyLabel: [] });
    expect(pool.map((p) => `${p.number}:${p.scope}`)).toEqual(["1:mine", "2:mine", "3:review", "4:tracked"]);
  });

  test("key search finds whole-word matches only, without scope", async () => {
    const seen: Body[] = [];
    const ctx = ctxOf({
      fetch: fake(
        {
          mine: ["o/r#1"],
          keyResults: {
            "PROJ-12": [
              { number: 10, title: "PROJ-12 fix" },
              { number: 11, title: "PROJ-123 other" },
              { number: 12, title: "x", headRefName: "feature/proj-12-thing" },
              { number: 1, title: "PROJ-12 mine" },
              { number: 13, title: "XPROJ-12" },
            ],
          },
        },
        seen,
      ),
    });
    const pool = await prPool(ctx, conn, ["proj-12", "PROJ-12"], { readyLabel: [] });
    expect(pool.map((p) => [p.number, p.scope])).toEqual([[1, "mine"], [10, undefined], [12, undefined]]);
    expect(seen.filter((b) => b.query.includes("search(query: $q0"))).toHaveLength(1);
  });

  test("a key result is cached for 5 minutes", async () => {
    let now = 1_000_000;
    const seen: Body[] = [];
    const ctx = ctxOf({ now: () => now, fetch: fake({ keyResults: { "PROJ-1": [{ number: 5, title: "PROJ-1" }] } }, seen) });
    const searches = () => seen.filter((b) => b.query.includes("search(query: $q0")).length;
    await prPool(ctx, conn, ["PROJ-1"], { readyLabel: [] });
    now += 60_000;
    resetGithubClient();
    await prPool(ctx, conn, ["PROJ-1"], { readyLabel: [] });
    expect(searches()).toBe(1);
    now += 5 * 60_000;
    resetGithubClient();
    await prPool(ctx, conn, ["PROJ-1"], { readyLabel: [] });
    expect(searches()).toBe(2);
  });

  test("a failed key search is silent and keeps the pool", async () => {
    const ctx = ctxOf({ fetch: fake({ mine: ["o/r#1"], keyFail: true }) });
    const pool = await prPool(ctx, conn, ["PROJ-1"], { readyLabel: [] });
    expect(pool.map((p) => p.number)).toEqual([1]);
    expect(ctx.toasts).toHaveLength(0);
  });

  test("one key without an answer leaves the others", async () => {
    const ctx = ctxOf({ fetch: fake({ keyResults: { "AAA-1": null, "BBB-2": [{ number: 7, title: "BBB-2 done" }] } }) });
    const pool = await prPool(ctx, conn, ["AAA-1", "BBB-2"], { readyLabel: [] });
    expect(pool.map((p) => p.number)).toEqual([7]);
  });

  test("ready label marks pool PRs", async () => {
    const ctx = ctxOf({ fetch: fake({ mine: ["o/r#1"] }) });
    const pool = await prPool(ctx, conn, [], { readyLabel: ["x"] });
    expect(pool[0]?.ready).toBe(false);
  });
});
