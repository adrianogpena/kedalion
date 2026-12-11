import { beforeAll, expect, test } from "bun:test";
import { provide } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { waitFor } from "../../../ui/test/core/fakes";
import { containersRenderer } from "../../src/panels/ops/containers";
import { podSideRenderer } from "../../src/panels/ops/pod-side";
import { podsRenderer } from "../../src/panels/ops/pods";
import { levelOf } from "../../src/panels/ops/pods-model";
import { timesheetRenderer, fmtH } from "../../src/panels/timesheet/timesheet";
import type { PanelCtx, SideCtx } from "../../src/types";

useDom();

let confirmed = true;
const asked: string[] = [];
const notices: string[] = [];

beforeAll(() => {
  provide("ask", {
    confirm: async (o) => {
      asked.push(o.message);
      return { ok: confirmed };
    },
    file: async () => undefined,
  });
  provide("notify", { toast: () => {}, notice: (t) => void notices.push(t), errorBar: () => {} });
});

interface Calls {
  acts: { action: string; payload: unknown }[];
  sides: { type: string; arg: unknown }[];
  saved: Record<string, unknown>[];
  refreshes: number;
}

function fakeCtx(config: Record<string, unknown>, reply: (action: string) => unknown = () => null): { ctx: PanelCtx; calls: Calls } {
  const calls: Calls = { acts: [], sides: [], saved: [], refreshes: 0 };
  const ctx = {
    config,
    act: async (action: string, payload?: unknown) => {
      calls.acts.push({ action, payload });
      return reply(action);
    },
    stream: async () => {},
    refresh: async () => void calls.refreshes++,
    saveConfig: async (p: Record<string, unknown>) => void calls.saved.push(p),
    openConfig: () => {},
    openSide: (type: string, arg: unknown) => void calls.sides.push({ type, arg }),
    setCount: () => {},
  } as unknown as PanelCtx;
  return { ctx, calls };
}

const pod = (name: string, extra = {}) => ({
  cluster: "aks-dev/core",
  context: "aks-dev",
  namespace: "core",
  name,
  status: "Running",
  tone: "ok",
  healthy: true,
  ready: "1/1",
  restarts: 0,
  urls: [],
  ...extra,
});

const podsData = {
  clusters: [
    { context: "aks-dev", namespace: "core" },
    { context: "aks-prod", namespace: "core", error: { class: "azureLogin", message: "Azure session expired.", login: true } },
  ],
  pods: [pod("core-api-1"), pod("core-api-2", { status: "CrashLoopBackOff", tone: "err", healthy: false, restarts: 9 })],
};

const clustersText = "aks-dev core core-api\naks-prod core billing";

test("pods renders fixture clusters with a per-cluster error", () => {
  const body = document.createElement("div");
  const { ctx } = fakeCtx({ clusters: clustersText, showHealthy: true });
  const h = podsRenderer.mount(body, ctx);
  h.update(podsData, undefined);
  expect(body.querySelectorAll("[data-pod]").length).toBe(2);
  const err = body.querySelector('[data-cerr="aks-prod/core"]');
  expect(err?.textContent).toContain("Login required.");
  expect(err?.textContent).toContain("Azure session expired.");
  h.destroy();
});

test("pods restart asks, then calls restart", async () => {
  const body = document.createElement("div");
  const { ctx, calls } = fakeCtx({ clusters: clustersText }, (a) => (a === "restart" ? { ok: true } : null));
  const h = podsRenderer.mount(body, ctx);
  h.update(podsData, undefined);
  confirmed = false;
  (body.querySelector('[data-pod="core-api-1"] [data-act="restart"]') as HTMLElement).click();
  await waitFor(() => asked.length === 1);
  expect(asked[0]).toContain("Delete pod core-api-1 in aks-dev/core?");
  expect(calls.acts.some((a) => a.action === "restart")).toBe(false);
  confirmed = true;
  (body.querySelector('[data-pod="core-api-1"] [data-act="restart"]') as HTMLElement).click();
  await waitFor(() => calls.acts.some((a) => a.action === "restart"));
  expect(calls.acts.find((a) => a.action === "restart")?.payload).toEqual({ context: "aks-dev", namespace: "core", pod: "core-api-1" });
  await waitFor(() => notices.length === 1);
  h.destroy();
});

test("pod logs append stream lines and abort on close", async () => {
  const el = document.createElement("div");
  let signal: AbortSignal | undefined;
  let emit: (m: unknown) => void = () => {};
  let payload: unknown;
  const sctx: SideCtx = { act: async () => ({ overview: {} }), config: {}, setTitle: () => {}, close: () => {} };
  const side = podSideRenderer.mount(
    el,
    {
      context: "aks-dev",
      namespace: "core",
      pod: "core-api-1",
      stream: (p: unknown, onLine: (l: unknown) => void, s?: AbortSignal) => {
        payload = p;
        signal = s;
        emit = onLine;
        return new Promise<void>(() => {});
      },
    },
    sctx,
  );
  (el.querySelector('[data-tab="logs"]') as HTMLElement).click();
  expect(payload).toEqual({ context: "aks-dev", namespace: "core", pod: "core-api-1", tail: 500 });
  emit({ lines: ["2026 INFO started", "2026 ERROR boom"] });
  emit({ lines: ["    at com.acme.Runner.run(Runner.java:1)"] });
  expect(el.querySelectorAll(".ops-logl").length).toBe(3);
  expect(el.querySelectorAll('.ops-logl[data-lvl="error"]').length).toBe(2);
  expect(signal?.aborted).toBe(false);
  side.destroy();
  expect(signal?.aborted).toBe(true);
});

test("log levels", () => {
  expect(levelOf("x WARNING y")).toBe("warn");
  expect(levelOf("plain")).toBeUndefined();
});

test("containers start, stop, restart and pin", async () => {
  const body = document.createElement("div");
  const { ctx, calls } = fakeCtx({ pinned: "db", showStopped: true });
  const h = containersRenderer.mount(body, ctx);
  const c = (name: string, state: string, extra = {}) => ({ id: name, name, ports: "", image: "img", state, status: state, created: 0, tone: "ok", ...extra });
  h.update({ machineDown: false, engine: "podman", containers: [c("db", "running", { pinned: true }), c("seed", "exited")] }, undefined);
  (body.querySelector('[data-act="ctr-stop"][data-id="db"]') as HTMLElement).click();
  await waitFor(() => calls.refreshes === 1);
  expect(calls.acts[0]).toEqual({ action: "stop", payload: { name: "db" } });
  (body.querySelector('[data-act="ctr-start"][data-id="seed"]') as HTMLElement).click();
  await waitFor(() => calls.refreshes === 2);
  expect(calls.acts[1]).toEqual({ action: "start", payload: { name: "seed" } });
  (body.querySelector('[data-act="ctr-pin"][data-id="seed"]') as HTMLElement).click();
  await waitFor(() => calls.saved.length === 1);
  expect(calls.saved[0]).toEqual({ pinned: "db\nseed" });
  (body.querySelector('[data-ctr="db"]') as HTMLElement).click();
  expect(calls.sides[0]?.type).toBe("ctr");
  h.update({ machineDown: true, engine: "podman", containers: [] }, undefined);
  (body.querySelector('[data-act="ctr-machine"]') as HTMLElement).click();
  await waitFor(() => calls.acts.some((a) => a.action === "machine-start"));
  h.destroy();
});

const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
const row = (ticket: string, hours: number[], commits = 0) => ({
  ticket,
  cells: days.map((day, i) => ({ day, hours: hours[i] ?? 0, commits: 0 })),
  total: hours.reduce((a, b) => a + b, 0),
  commits,
});

test("timesheet shows hours with totals", () => {
  const body = document.createElement("div");
  const { ctx } = fakeCtx({ roots: "C:/work", includeGit: true, idleMinutes: 15 });
  const h = timesheetRenderer.mount(body, ctx);
  h.update(
    { state: "ok", noRoots: false, week: { days }, rows: [row("PRJ-1", [1.5, 2]), row("(no ticket)", [0.25])], dayTotals: [1.75, 2, 0, 0, 0], total: 3.75 },
    undefined,
  );
  const first = body.querySelector('tr[data-ticket="PRJ-1"]')!;
  expect(first.querySelectorAll("td")[1]!.textContent).toBe("1:30");
  expect(first.querySelectorAll("td")[6]!.textContent).toBe("3:30");
  expect(body.querySelector("[data-week-total]")!.textContent).toBe("3:45");
  expect(fmtH(0)).toBe("");
  h.destroy();
});

test("timesheet shows the indexing state and the roots hint", () => {
  const body = document.createElement("div");
  const { ctx } = fakeCtx({ roots: "C:/work" });
  const h = timesheetRenderer.mount(body, ctx);
  h.update({ state: "indexing", noRoots: false, week: { days }, rows: [], dayTotals: [], total: 0 }, undefined);
  expect(body.textContent).toContain("Indexing sessions");
  const b2 = document.createElement("div");
  const e = fakeCtx({ roots: "" });
  const h2 = timesheetRenderer.mount(b2, e.ctx);
  h2.update(undefined, undefined);
  expect(b2.textContent).toContain("Add folders to count sessions in");
  h.destroy();
  h2.destroy();
});
