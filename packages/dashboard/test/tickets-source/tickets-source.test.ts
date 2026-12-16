import { beforeEach, describe, expect, test } from "bun:test";
import { resetNotifyChanges } from "@kedalion/collectors";
import { AppError } from "@kedalion/contract";
import { createTicketStore, type Ticket, type TicketBoard } from "../../src/ext/g10";
import { dashboardMigrations } from "../../src/ext/g3";
import { createTicketKeysSource, createTicketsSource, startTickets, ticketKinds, ticketSources, type TicketsDeps } from "../../src/ext/g11";
import type { TrackedPr } from "../../src/ext/g8";
import { createTestSourceCtx, testBaseline, testConnection, type TestSourceCtx } from "../../src/testing";
import type { DashboardRuntime, LayoutItem } from "../../src/types";

beforeEach(() => resetNotifyChanges());

const pr = (over: Partial<TrackedPr> = {}): TrackedPr => ({
  owner: "o",
  repo: "r",
  number: 1,
  title: "ABC-1 change",
  url: "u",
  state: "open",
  draft: false,
  branch: "feature/abc-1-x",
  labels: [],
  reviewDecision: null,
  changesRequested: false,
  checks: { state: "passed", passed: 1, total: 1, details: [] },
  ready: false,
  rc: false,
  scope: "mine",
  ...over,
});

const ticket = (id: string, key: string, status = "Open", over: Partial<Ticket> = {}): Ticket => ({ id, key, description: "", status, autoMove: null, podLinks: [], aliases: [], order: 0, ...over });

const jiraRaw = (key: string, status = "Open", assignee = "", priority = "") => ({
  key,
  fields: { summary: `S ${key}`, status: { name: status }, priority: priority ? { name: priority } : null, assignee: assignee ? { displayName: assignee } : null },
});

function setup(o: { github?: boolean; jira?: boolean; tickets?: Ticket[]; pods?: unknown; config?: { notify?: unknown } } = {}) {
  const conns: Parameters<typeof createTestSourceCtx>[0] = { connections: {} };
  if (o.github !== false) conns.connections!.github = testConnection("github");
  if (o.jira !== false) conns.connections!.jira = testConnection("jira");
  const ctx = createTestSourceCtx({ ...conns, config: o.config, migrate: (db) => void dashboardMigrations().forEach((m) => m.up(db)), key: "tickets:{}" });
  const store = createTicketStore(ctx.db);
  if (o.tickets) store.update((b) => void b.tickets.push(...o.tickets!.map((t, i) => ({ ...t, order: i }))));
  const original = ctx.subscribe;
  ctx.subscribe = (topic, l) => {
    if (topic === "pods:*") {
      if (o.pods === "throw") throw new Error("not ready");
      l(o.pods ?? []);
      return () => {};
    }
    return original(topic, l);
  };
  return { ctx, store };
}

const podsData = (...names: string[]) => [{ key: "k", data: { clusters: [], pods: names.map((name) => ({ context: "c", namespace: "n", name, healthy: true })) } }];

function deps(over: Partial<TicketsDeps> = {}): TicketsDeps {
  return { prPool: async () => [], jiraSearchKeys: async () => [], jiraProjectKeys: async () => [], remoteCacheMs: 0, ...over };
}

const run = (source: ReturnType<typeof createTicketsSource>, ctx: TestSourceCtx, config = {}) => source.fetch!({ ticketPattern: "[A-Z][A-Z0-9]+-\\d+", autoMove: true, readyLabel: [], notify: true, ...config }, ctx);

describe("definition", () => {
  test("source and kind", () => {
    const [tickets, keys] = ticketSources();
    expect(tickets).toMatchObject({ id: "tickets", ttl: 60_000, unchangedBackoff: true, notifies: true, connections: ["github", "jira"], settings: ["dashboard.tickets", "dashboard.github"] });
    expect(keys).toMatchObject({ id: "ticket-keys" });
    expect(keys?.ttl).toBeUndefined();
    expect(ticketKinds()[0]).toMatchObject({ id: "tickets", category: "core", size: { w: 12, h: 12, minW: 2, minH: 5 }, allowMultiple: false, source: "tickets" });
  });
});

describe("pipeline", () => {
  test("links PRs and pods, returns columns as statuses", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1")], pods: podsData("abc-1-api-5d8f7c9b6-x2k4z") });
    const data = await run(createTicketsSource(deps({ prPool: async () => [pr()] })), ctx);
    expect(data.statuses).toEqual(["Open", "In Progress", "In Review", "Done"]);
    expect(data.links.t1?.prs).toHaveLength(1);
    expect(data.links.t1?.autoPods).toHaveLength(1);
    expect(data.pods).toHaveLength(1);
    expect(data.prError).toBeUndefined();
  });

  test("a PR failure sets prError, no PRs and no auto-move", async () => {
    const { ctx, store } = setup({ tickets: [ticket("t1", "ABC-1")] });
    const data = await run(createTicketsSource(deps({ prPool: async () => Promise.reject(new Error("boom")) })), ctx);
    expect(data.prError).toBe(true);
    expect(data.links.t1?.prs).toEqual([]);
    expect(store.read().tickets[0]?.status).toBe("Open");
  });

  test("a rate limit holds the next poll", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1")] });
    const err = new AppError("internal", "source-rate-limited", "limited", undefined, { retryAfterMs: 90_000 });
    const data = await run(createTicketsSource(deps({ prPool: async () => Promise.reject(err) })), ctx);
    expect(data.prError).toBe(true);
    expect(ctx.holds).toEqual([90_000]);
  });

  test("no GitHub connection: no error, no request, no auto-move", async () => {
    let called = 0;
    const { ctx, store } = setup({ github: false, tickets: [ticket("t1", "ABC-1")] });
    const data = await run(createTicketsSource(deps({ prPool: async () => (called++, [pr()]) })), ctx);
    expect(called).toBe(0);
    expect(data.prError).toBeUndefined();
    expect(data.links.t1?.prs).toEqual([]);
    expect(store.read().tickets[0]?.status).toBe("Open");
  });

  test("Jira failure gives no Jira data and no notification", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1")] });
    const data = await run(createTicketsSource(deps({ jiraSearchKeys: async () => Promise.reject(new Error("down")) })), ctx);
    expect(data.jira).toEqual({});
    expect(data.jiraBaseUrl).toBe("https://jira.test");
    expect(ctx.toasts).toEqual([]);
  });

  test("no Jira connection leaves jiraBaseUrl empty; only matching keys are searched", async () => {
    const searched: string[][] = [];
    const a = setup({ jira: false, tickets: [ticket("t1", "ABC-1")] });
    expect((await run(createTicketsSource(deps()), a.ctx)).jiraBaseUrl).toBe("");
    const b = setup({ tickets: [ticket("t1", "ABC-1"), ticket("t2", "not a key")] });
    await run(createTicketsSource(deps({ jiraSearchKeys: async (_c, _n, keys) => (searched.push([...keys]), []) })), b.ctx);
    expect(searched).toEqual([["ABC-1"]]);
  });

  test("keys and aliases go to the PR pool", async () => {
    const seen: string[][] = [];
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1", "Open", { aliases: ["XYZ-9"] })] });
    await run(createTicketsSource(deps({ prPool: async (_c, _n, keys) => (seen.push([...keys]), []) })), ctx);
    expect(seen).toEqual([["ABC-1", "XYZ-9"]]);
  });

  test("pods subscription that throws gives no pods", async () => {
    const { ctx } = setup({ pods: "throw" });
    expect((await run(createTicketsSource(deps()), ctx)).pods).toEqual([]);
  });

  test("drift flag from the Jira status map", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1", "Open")] });
    ctx.settings = () => ({ ...createTestSourceCtx().settings(), tickets: { ...createTestSourceCtx().settings().tickets, jiraStatusMap: { "in progress": "In Progress" } } });
    const data = await run(createTicketsSource(deps({ jiraSearchKeys: async () => [jiraRaw("ABC-1", "In Progress")] })), ctx);
    expect(data.drift.t1).toEqual({ expected: "In Progress", direction: "ahead", muted: false });
  });
});

describe("auto-move", () => {
  test("moves once and records the memory", async () => {
    const { ctx, store } = setup({ tickets: [ticket("t1", "ABC-1", "Open")] });
    const source = createTicketsSource(deps({ prPool: async () => [pr()] }));
    const first = await run(source, ctx);
    expect(first.tickets[0]?.status).toBe("In Review");
    expect(store.read().autoMoveMemory["ABC-1"]).toEqual(["openPr"]);
    store.update((b) => void (b.tickets[0]!.status = "Open"));
    const second = await run(source, ctx);
    expect(second.tickets[0]?.status).toBe("Open");
  });

  test("autoMove false keeps the ticket", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1", "Open")] });
    const data = await run(createTicketsSource(deps({ prPool: async () => [pr()] })), ctx, { autoMove: false });
    expect(data.tickets[0]?.status).toBe("Open");
  });
});

describe("ignored", () => {
  const board = (b: TicketBoard) => void b.ignored.push("ABC-7", "ABC-8");
  test("pruned when PRs succeeded and pods exist", async () => {
    const { ctx, store } = setup({ pods: podsData("abc-7-api-5d8f7c9b6-x2k4z") });
    store.update(board);
    const data = await run(createTicketsSource(deps()), ctx);
    expect(data.ignored).toEqual(["ABC-7"]);
    expect(store.read().ignored).toEqual(["ABC-7"]);
  });
  test("kept without pods or after a PR error", async () => {
    const a = setup();
    a.store.update(board);
    expect((await run(createTicketsSource(deps()), a.ctx)).ignored).toEqual(["ABC-7", "ABC-8"]);
    const b = setup({ pods: podsData("abc-7-api-5d8f7c9b6-x2k4z") });
    b.store.update(board);
    const data = await run(createTicketsSource(deps({ prPool: async () => Promise.reject(new Error("x")) })), b.ctx);
    expect(data.ignored).toEqual(["ABC-7", "ABC-8"]);
  });
});

describe("notifications", () => {
  test("a changed status, assignee and priority give lines; first sight gives none", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "ABC-1")] });
    let issue = jiraRaw("ABC-1", "Open", "", "");
    const source = createTicketsSource(deps({ jiraSearchKeys: async () => [issue] }));
    await run(source, ctx);
    expect(ctx.toasts).toEqual([]);
    issue = jiraRaw("ABC-1", "Done", "Ann", "High");
    await run(source, ctx);
    const bodies = ctx.toasts.map((t) => `${t.title}|${t.body}`).sort();
    expect(bodies).toEqual(["Tickets - Assignee|ABC-1: Unassigned -> Ann", "Tickets - Priority|ABC-1: No priority -> High", "Tickets - Status|ABC-1: Open -> Done"]);
  });

  test("a single change carries the Jira url; notify false is silent", async () => {
    const quiet = setup({ tickets: [ticket("t1", "ABC-1")], config: { notify: false } });
    let issue = jiraRaw("ABC-1", "Open");
    const s1 = createTicketsSource(deps({ jiraSearchKeys: async () => [issue] }));
    await run(s1, quiet.ctx);
    issue = jiraRaw("ABC-1", "Done");
    await run(s1, quiet.ctx);
    expect(quiet.ctx.toasts).toEqual([]);
    const loud = setup({ tickets: [ticket("t1", "ABC-1")] });
    issue = jiraRaw("ABC-1", "Open");
    const s2 = createTicketsSource(deps({ jiraSearchKeys: async () => [issue] }));
    await run(s2, loud.ctx);
    issue = jiraRaw("ABC-1", "Done");
    await run(s2, loud.ctx);
    expect(loud.ctx.toasts[0]?.url).toBe("https://jira.test/browse/ABC-1");
  });
});

describe("ticket-keys", () => {
  test("board keys with aliases plus Jira prefixes, upper-case", async () => {
    const { ctx } = setup({ tickets: [ticket("t1", "abc-1", "Open", { aliases: ["xyz-2"] })] });
    const data = await createTicketKeysSource(deps({ jiraProjectKeys: async () => ["abc", "XYZ"] })).fetch!({}, ctx);
    expect([...data.keys].sort()).toEqual(["ABC-1", "XYZ-2"]);
    expect(data.prefixes).toEqual(["ABC", "XYZ"]);
  });
  test("a failing project lookup gives no prefixes", async () => {
    const { ctx } = setup();
    const data = await createTicketKeysSource(deps({ jiraProjectKeys: async () => Promise.reject(new Error("x")) })).fetch!({}, ctx);
    expect(data).toEqual({ keys: [], prefixes: [] });
  });
});

describe("subscriber", () => {
  function runtime(items: LayoutItem[]) {
    const { ctx } = setup();
    const mctx = ctx.mctx;
    const subs: string[] = [];
    const offs: string[] = [];
    let fail = 0;
    mctx.fill({
      subscribe: ((topic: string) => {
        if (fail > 0) {
          fail--;
          throw new Error("notReady");
        }
        subs.push(topic);
        return () => void offs.push(topic);
      }) as never,
    });
    const state = { items };
    const listeners = new Set<() => void>();
    const rt = {
      mctx,
      layouts: {
        items: () => state.items,
        firstItemOfKind: (k: string) => state.items.find((i) => i.kind === k),
        onChange: (cb: () => void) => (listeners.add(cb), () => void listeners.delete(cb)),
      },
      baseline: testBaseline(mctx),
    } as unknown as DashboardRuntime;
    return { rt, state, subs, offs, change: () => listeners.forEach((l) => l()), failNext: (n: number) => (fail = n), mctx };
  }
  const item = (config?: Record<string, unknown>): LayoutItem => ({ id: "i", kind: "tickets", x: 0, y: 0, w: 12, h: 12, config });

  test("subscribes while an item exists, follows config, drops when gone", () => {
    const r = runtime([item({ notify: true })]);
    const s = startTickets(r.rt);
    expect(r.subs).toEqual(['tickets:{"notify":true}']);
    s.sync();
    expect(r.subs).toHaveLength(1);
    r.state.items = [item({ notify: false })];
    r.change();
    expect(r.offs).toEqual(['tickets:{"notify":true}']);
    expect(r.subs[1]).toBe('tickets:{"notify":false}');
    r.state.items = [];
    r.change();
    expect(r.offs).toHaveLength(2);
    s.stop();
  });

  test("an empty config and no item with board tickets subscribe to {}", () => {
    const r = runtime([]);
    const s = startTickets(r.rt);
    expect(r.subs).toEqual([]);
    createTicketStore(r.mctx.db).update((b) => void b.tickets.push(ticket("t1", "ABC-1")));
    s.sync();
    expect(r.subs).toEqual(["tickets:{}"]);
    s.stop();
    expect(r.offs).toEqual(["tickets:{}"]);
  });

  test("a throwing subscribe is retried by the next sync", () => {
    const r = runtime([item()]);
    r.failNext(1);
    const s = startTickets(r.rt);
    expect(r.subs).toEqual([]);
    s.sync();
    expect(r.subs).toEqual(["tickets:{}"]);
    s.stop();
  });
});
