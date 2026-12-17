import { describe, expect, test } from "bun:test";
import { BURST_EVENTS, BURST_RECONCILE_MS, createFoldedRunner, createIndexWatch } from "../../src/ext/g13";

function harness(dirs: string[] = ["/a/projects", "/a/sessions"]) {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const cbs = new Map<string, (n: number) => void>();
  const closed: string[] = [];
  const triggers: string[] = [];
  const w = createIndexWatch({
    dirs: () => dirs,
    spoolDirs: () => ["/k/spool"],
    onTrigger: (k) => triggers.push(k),
    watch: (dir, cb) => {
      cbs.set(dir, cb);
      return () => closed.push(dir);
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  });
  const fire = (ms: number) => {
    const t = timers.find((x) => x.live && x.ms === ms);
    if (!t) throw new Error(`no timer ${ms}`);
    t.live = false;
    t.fn();
  };
  return { w, cbs, closed, triggers, timers, fire };
}

describe("createIndexWatch", () => {
  test("events of one window fold into one change after 300 ms", () => {
    const h = harness();
    h.cbs.get("/a/projects")?.(1);
    h.cbs.get("/a/sessions")?.(1);
    h.cbs.get("/a/projects")?.(1);
    expect(h.triggers).toEqual([]);
    h.fire(300);
    expect(h.triggers).toEqual(["change"]);
    h.w.stop();
  });

  test("a burst of 1001 events schedules the 2 s reconcile, 1000 does not", () => {
    const h = harness();
    h.cbs.get("/a/projects")?.(BURST_EVENTS);
    h.fire(300);
    expect(h.timers.some((t) => t.live && t.ms === BURST_RECONCILE_MS)).toBe(false);
    h.cbs.get("/a/projects")?.(BURST_EVENTS + 1);
    h.fire(300);
    expect(BURST_RECONCILE_MS).toBe(2000);
    h.fire(BURST_RECONCILE_MS);
    expect(h.triggers).toEqual(["change", "change", "reconcile"]);
    h.w.stop();
  });

  test("spool events fire one spool trigger, not a change", () => {
    const h = harness();
    h.cbs.get("/k/spool")?.(1);
    h.cbs.get("/k/spool")?.(1);
    h.fire(300);
    expect(h.triggers).toEqual(["spool"]);
    expect(h.timers.some((t) => t.live && t.ms === 300)).toBe(false);
    h.w.stop();
  });

  test("the 60 s reconcile re-arms and picks up new dirs; stop closes watchers", () => {
    const dirs = ["/a/projects"];
    const h = harness(dirs);
    dirs.push("/a/spool");
    h.fire(60_000);
    expect(h.triggers).toEqual(["reconcile"]);
    expect(h.cbs.has("/a/spool")).toBe(true);
    expect(h.timers.some((t) => t.live && t.ms === 60_000)).toBe(true);
    h.w.stop();
    expect(h.closed.sort()).toEqual(["/a/projects", "/a/spool", "/k/spool"]);
    h.cbs.get("/a/projects")?.(5);
    expect(h.timers.some((t) => t.live && t.ms === 300)).toBe(false);
  });
});

describe("createFoldedRunner", () => {
  test("requests during a run fold into one more run", async () => {
    const runs: number[][] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const runner = createFoldedRunner<number[]>(
      async (req) => {
        runs.push(req);
        if (runs.length === 1) await gate;
      },
      (a, b) => [...a, ...b],
    );
    runner.request([1]);
    runner.request([2]);
    runner.request([3]);
    release();
    await runner.idle();
    expect(runs).toEqual([[1], [2, 3]]);
  });
});
