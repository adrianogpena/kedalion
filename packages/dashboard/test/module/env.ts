import { collectorsHost, collectorsModule, resetNotifyChanges, setBaselineMode } from "@kedalion/collectors";
import { coreMigration1 } from "@kedalion/core";
import { createTestModuleContext, type TestModuleContext } from "@kedalion/core/testing";
import { setDashboardDeps, type DashboardDeps } from "../../src/ext/g19";
import { dashboardModule } from "../../src/module";
import type { LayoutItem } from "../../src/types";

export const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });

export async function until(cond: () => unknown, what = "condition", ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const item = (id: string, kind: string, config: Record<string, unknown> = {}, y = 0, size = { w: 8, h: 14 }): LayoutItem => ({ id, kind, x: 0, y, ...size, config });

export interface Env {
  mctx: TestModuleContext;
  start(opts?: { collectors?: boolean }): Promise<void>;
  quit(): Promise<void>;
  call<T = unknown>(id: string, input?: unknown): Promise<T>;
  saveLayout(items: LayoutItem[]): Promise<unknown>;
  host(): ReturnType<typeof collectorsHost.get>;
  toasts(): { view: string; title: string; body: string }[];
}

/** The collectors and dashboard modules over one in-memory test context. */
export function createEnv(deps: DashboardDeps = {}, existing?: TestModuleContext): Env {
  setDashboardDeps(deps);
  resetNotifyChanges();
  setBaselineMode("clean");
  const mctx = existing ?? createTestModuleContext({ modules: [collectorsModule, dashboardModule] });
  if (!existing) {
    coreMigration1.up(mctx.db);
    for (const m of mctx.registry.migrations) m.up(mctx.db);
  }
  return {
    mctx,
    async start(opts = {}) {
      if (opts.collectors !== false) await collectorsModule.start!(mctx);
      await dashboardModule.start!(mctx);
    },
    async quit() {
      await dashboardModule.onQuit!();
      await collectorsModule.onQuit!();
    },
    async call(id, input = {}) {
      const route = mctx.registry.routes.find((r) => r.def.id === id);
      if (!route) throw new Error(`No route ${id}`);
      return (await route.handler(input as never, { signal: new AbortController().signal } as never)) as never;
    },
    saveLayout(items) {
      return this.call("dashboard.layouts.save", { state: { active: "main", layouts: [{ id: "main", name: "Main", items }] } });
    },
    host: () => collectorsHost.get(),
    toasts: () => mctx.notifier.log().filter((t) => t.view === "dashboard"),
  };
}

export const processResult = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false, capped: false, aborted: false });

export function fakeGithub() {
  const state = { ci: "PENDING", status: 200, requests: [] as string[], tokenCalls: 0, graphql: 0 };
  const node = () => ({
    number: 1,
    title: "Change the thing",
    url: "https://github.test/o/r/pull/1",
    state: "OPEN",
    headRefName: "feature/x",
    baseRefName: "main",
    updatedAt: "2026-12-11T10:00:00Z",
    createdAt: "2026-12-10T10:00:00Z",
    repository: { nameWithOwner: "o/r" },
    author: { login: "me" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: state.ci } } }] },
  });
  const fetchFn = (async (input: unknown) => {
    const url = input instanceof Request ? input.url : String(input);
    state.requests.push(url);
    if (state.status !== 200) return new Response("{}", { status: state.status });
    if (url.endsWith("/graphql")) {
      state.graphql++;
      return json({ data: { search: { issueCount: 1, nodes: [node()] }, rateLimit: { remaining: 5000, limit: 5000 } } });
    }
    return json([]);
  }) as unknown as typeof fetch;
  const run = (async (cmd: string, args: string[]) => {
    if (cmd === "gh" && args[0] === "auth") state.tokenCalls++;
    return processResult("ghtoken\n");
  }) as unknown as NonNullable<DashboardDeps["run"]>;
  return { state, fetch: fetchFn, run };
}
