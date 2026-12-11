import { describe, expect, test } from "bun:test";
import { QUERY_BUDGET_MS, createDispatcher, startEndOfSession } from "../src/end-of-session";
import { startConsoleCtrl } from "../src/win/console-ctrl";
import { QUERY_ALLOW, QUERY_VETO, SLOT_FORCE_CLOSE, SLOT_QUERY, SLOT_ZOOM_SEQ, answerQuery, createControl } from "../src/win/end-of-session";
import { openMacWindow, type MacWebview } from "../src/mac/window";
import type { WindowPlacement } from "../src/shell-host";
import { openNativeWindow, placementToRect, rectToPlacement, watchPageSocket, type CrashClock, type WindowNative, type WorkerLike } from "../src/win/window";
import { runWindow, type OpenRequest, type WebviewLike, type WorkerEvent, type WorkerNative } from "../src/win/window-worker";

class FakeWorker implements WorkerLike {
  sent: unknown[] = [];
  terminated = false;
  private onMessage: Array<(e: { data: WorkerEvent }) => void> = [];
  private onError: Array<(e: { message?: string }) => void> = [];
  postMessage(msg: unknown) {
    this.sent.push(msg);
  }
  addEventListener(type: "message" | "error", cb: never) {
    (type === "message" ? this.onMessage : this.onError).push(cb);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data: WorkerEvent) {
    for (const cb of this.onMessage) cb({ data });
  }
}

function fakeNative() {
  const calls: string[] = [];
  let placement: WindowPlacement | undefined = { x: 10, y: 20, w: 800, h: 600, maximized: false };
  const native: WindowNative = {
    show: (h) => void calls.push(`show ${h}`),
    focus: (h) => void calls.push(`focus ${h}`),
    isWindow: () => true,
    close: (h) => void calls.push(`close ${h}`),
    setTitle: (h, t) => void calls.push(`title ${h} ${t}`),
    setIcon: () => {},
    getPlacement: () => placement,
    setPlacement: () => {},
  };
  return { native, calls, setPlacement: (p: WindowPlacement | undefined) => (placement = p) };
}

const opts = { id: "main", url: "http://127.0.0.1:1/", title: "Kedalion" };

describe("WindowHandle over the Worker protocol", () => {
  test("posts open, then acts on the handle once opened", () => {
    const worker = new FakeWorker();
    const f = fakeNative();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: f.native });
    const open = worker.sent[0] as OpenRequest;
    expect(open).toMatchObject({ type: "open", id: "main", url: opts.url, title: "Kedalion", endSession: false });
    h.focus();
    expect(f.calls).toEqual([]);
    h.setTitle("Later");
    worker.emit({ type: "opened", hwnd: "77" });
    expect(f.calls).toEqual(["title 77 Later"]);
    h.focus();
    h.show();
    h.close();
    expect(f.calls.slice(1)).toEqual(["focus 77", "show 77", "close 77"]);
  });

  test("close before the window exists is applied once it opens", () => {
    const worker = new FakeWorker();
    const f = fakeNative();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: f.native });
    h.close();
    worker.emit({ type: "opened", hwnd: "5" });
    expect(f.calls).toContain("close 5");
  });

  test("onClose runs once, also for late subscribers; placement is kept from the close request", () => {
    const worker = new FakeWorker();
    const f = fakeNative();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: f.native });
    let n = 0;
    h.onClose(() => n++);
    worker.emit({ type: "opened", hwnd: "5" });
    expect(h.placement()).toEqual({ x: 10, y: 20, w: 800, h: 600, maximized: false });
    const atClose: WindowPlacement = { x: 1, y: 2, w: 300, h: 400, maximized: true };
    worker.emit({ type: "close-requested", placement: atClose });
    f.setPlacement(undefined);
    worker.emit({ type: "closed" });
    worker.emit({ type: "closed" });
    expect(n).toBe(1);
    expect(worker.terminated).toBe(true);
    expect(h.placement()).toEqual(atClose);
    let late = 0;
    h.onClose(() => late++);
    expect(late).toBe(1);
  });

  test("guardClose: a close request reaches onCloseRequest with the placement, the window stays", () => {
    const worker = new FakeWorker();
    const h = openNativeWindow({ ...opts, guardClose: true }, { createWorker: () => worker, native: fakeNative().native });
    expect((worker.sent[0] as OpenRequest).guardClose).toBe(true);
    let requests = 0;
    let closed = 0;
    h.onCloseRequest(() => requests++);
    h.onClose(() => closed++);
    worker.emit({ type: "opened", hwnd: "5" });
    const at: WindowPlacement = { x: 1, y: 2, w: 300, h: 400, maximized: false };
    worker.emit({ type: "close-requested", placement: at });
    expect(requests).toBe(1);
    expect(closed).toBe(0);
    expect(h.placement()).toEqual({ x: 10, y: 20, w: 800, h: 600, maximized: false });
  });

  test("guardClose: handle.close() sets the force flag and its own close request is not reported", () => {
    const worker = new FakeWorker();
    const f = fakeNative();
    const h = openNativeWindow({ ...opts, guardClose: true }, { createWorker: () => worker, native: f.native });
    const control = (worker.sent[0] as OpenRequest).control;
    let requests = 0;
    h.onCloseRequest(() => requests++);
    worker.emit({ type: "opened", hwnd: "5" });
    expect(Atomics.load(new Int32Array(control), SLOT_FORCE_CLOSE)).toBe(0);
    h.close();
    expect(Atomics.load(new Int32Array(control), SLOT_FORCE_CLOSE)).toBe(1);
    expect(f.calls).toContain("close 5");
    worker.emit({ type: "close-requested" });
    expect(requests).toBe(0);
  });

  test("without guardClose a close request is not reported", () => {
    const worker = new FakeWorker();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: fakeNative().native });
    let requests = 0;
    h.onCloseRequest(() => requests++);
    worker.emit({ type: "close-requested" });
    expect(requests).toBe(0);
  });

  test("crashed event reaches onCrash", () => {
    const worker = new FakeWorker();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: fakeNative().native });
    let crashed = 0;
    h.onCrash(() => crashed++);
    worker.emit({ type: "crashed", kind: 0 });
    expect(crashed).toBe(1);
  });

  test("setZoom writes the mailbox the Worker polls", () => {
    const worker = new FakeWorker();
    const h = openNativeWindow(opts, { createWorker: () => worker, native: fakeNative().native });
    const control = (worker.sent[0] as OpenRequest).control;
    h.setZoom(1.25);
    h.setZoom(-1);
    expect(new Float64Array(control, 8, 1)[0]).toBe(1.25);
    expect(Atomics.load(new Int32Array(control), SLOT_ZOOM_SEQ)).toBe(1);
  });

  test("end-session events go to the dispatcher and release the Worker", async () => {
    const worker = new FakeWorker();
    const seen: string[] = [];
    const dispatcher = createDispatcher({
      query: async () => void seen.push("query"),
      end: (c) => void seen.push(`end ${c}`),
    });
    openNativeWindow(opts, { createWorker: () => worker, native: fakeNative().native, endOfSession: dispatcher });
    const open = worker.sent[0] as OpenRequest;
    expect(open.endSession).toBe(true);
    worker.emit({ type: "end-session-query" });
    await Bun.sleep(5);
    expect(Atomics.load(new Int32Array(open.control), SLOT_QUERY)).toBe(QUERY_ALLOW);
    worker.emit({ type: "end-session-end", confirmed: true });
    await Bun.sleep(5);
    expect(seen).toEqual(["query", "end true"]);
  });
});

describe("window Worker body", () => {
  test("opens the window, reports events, applies zoom from the mailbox", () => {
    const control = createControl();
    const events: WorkerEvent[] = [];
    const calls: string[] = [];
    let tick: () => void = () => {};
    let hooks: Parameters<WorkerNative["installProc"]>[1] | undefined;
    let crash: (k: number) => void = () => {};
    const view: WebviewLike = {
      unsafeHandle: 1,
      unsafeWindowHandle: 42,
      title: "",
      navigate: (u) => void calls.push(`navigate ${u}`),
      init: (js) => void calls.push(`init ${js}`),
      run: () => {
        hooks?.onClose();
        crash(1);
        crash(6);
        new Float64Array(control, 8, 1)[0] = 1.5;
        Atomics.add(new Int32Array(control), SLOT_ZOOM_SEQ, 1);
        tick();
      },
    };
    const native: WorkerNative = {
      show: () => void calls.push("show"),
      setIcon: (_h, p) => void calls.push(`icon ${p}`),
      getPlacement: () => ({ x: 1, y: 2, w: 3, h: 4, maximized: false }),
      setPlacement: () => void calls.push("placement"),
      setTimer: (_h, _ms, cb) => {
        tick = cb;
        return () => void calls.push("timer stopped");
      },
      installProc: (_h, hk) => void (hooks = hk),
      subscribeCrash: (_h, cb) => ((crash = cb), true),
      setZoom: (_h, f) => void calls.push(`zoom ${f}`),
    };
    const placement = { x: 5, y: 6, w: 700, h: 500, maximized: false };
    const req: OpenRequest = { type: "open", id: "a", url: "http://x/", title: "T", icon: "a.ico", placement, control, endSession: false };
    runWindow(req, { Webview: class { constructor() { return view; } } as never, native, post: (e) => void events.push(e) });
    expect(view.title).toBe("T");
    expect(calls).toEqual(["show", "icon a.ico", "placement", "navigate http://x/", "zoom 1.5", "timer stopped"]);
    expect(events.map((e) => e.type)).toEqual(["opened", "close-requested", "crashed", "closed"]);
    expect(events[0]).toEqual({ type: "opened", hwnd: "42" });
    expect(events[2]).toEqual({ type: "crashed", kind: 1 });
  });

  test("a webview that failed to start reports an error and does not run", () => {
    const events: WorkerEvent[] = [];
    const view = { unsafeHandle: null, unsafeWindowHandle: null, title: "", navigate() {}, init() {}, run: () => events.push({ type: "closed" }) };
    const req = { type: "open", id: "a", url: "u", title: "t", control: createControl(), endSession: false } as OpenRequest;
    runWindow(req, { Webview: class { constructor() { return view; } } as never, native: {} as WorkerNative, post: (e) => void events.push(e) });
    expect(events.map((e) => e.type)).toEqual(["error"]);
  });
});

describe("end of session", () => {
  test("dispatch: query allows, then end(true) runs once", async () => {
    const seen: string[] = [];
    const d = createDispatcher({ query: async () => void seen.push("query"), end: (c) => void seen.push(`end ${c}`) });
    expect(await d.query()).toBe(true);
    await d.end(true);
    await d.end(true);
    expect(seen).toEqual(["query", "end true"]);
  });

  test("dispatch: a rejected query is a veto, end(false) follows", async () => {
    const seen: string[] = [];
    const d = createDispatcher({ query: () => Promise.reject(new Error("busy")), end: (c) => void seen.push(`end ${c}`) });
    expect(await d.query()).toBe(false);
    await d.end(false);
    await d.end(false);
    expect(seen).toEqual(["end false", "end false"]);
  });

  test("dispatch: no answer inside the budget allows; concurrent queries share one call", async () => {
    let calls = 0;
    let timer: (() => void) | undefined;
    let waited = 0;
    const d = createDispatcher(
      { query: () => (calls++, new Promise<void>(() => {})), end: () => {} },
      { setTimer: (fn, ms) => ((timer = fn), (waited = ms), 1), clearTimer: () => {} },
    );
    const a = d.query();
    const b = d.query();
    expect(calls).toBe(1);
    expect(waited).toBe(QUERY_BUDGET_MS);
    timer?.();
    expect(await a).toBe(true);
    expect(await b).toBe(true);
  });

  test("window source: answerQuery writes allow or veto for the blocked Worker", async () => {
    for (const [ok, flag] of [[true, QUERY_ALLOW], [false, QUERY_VETO]] as const) {
      const control = createControl();
      await answerQuery(control, { query: async () => ok, end: async () => {} });
      expect(Atomics.load(new Int32Array(control), SLOT_QUERY)).toBe(flag);
    }
  });

  test("startEndOfSession: window source routes through windows, console source registers", async () => {
    const handler = { query: async () => {}, end: () => {} };
    const w = startEndOfSession(handler, { platform: "win32", source: "window" });
    expect(w.viaWindows).toBe(true);
    let stopped = false;
    let seenDispatcher: unknown;
    const c = startEndOfSession(handler, {
      platform: "win32",
      source: "console",
      console: (d) => ((seenDispatcher = d), () => void (stopped = true)),
    });
    expect(c.viaWindows).toBe(false);
    expect(seenDispatcher).toBe(c.dispatcher);
    c.stop();
    expect(stopped).toBe(true);
    expect(startEndOfSession(handler, { platform: "darwin", source: "window" }).viaWindows).toBe(false);
  });

  test("console source: logoff and shutdown run query then end; other events are ignored", async () => {
    const seen: string[] = [];
    const d = createDispatcher({ query: async () => void seen.push("query"), end: (c) => void seen.push(`end ${c}`) });
    let cb: (t: number) => number = () => 0;
    startConsoleCtrl(d, { register: (fn) => ((cb = fn), () => {}) });
    expect(cb(0)).toBe(0);
    expect(cb(5)).toBe(1);
    await Bun.sleep(5);
    expect(seen).toEqual(["query", "end true"]);
  });
});

describe("crash fallback timer", () => {
  function clock() {
    let t = 0;
    let fn: (() => void) | undefined;
    const c: CrashClock = {
      now: () => t,
      setInterval: (f) => ((fn = f), 1),
      clearInterval: () => void (fn = undefined),
    };
    return { c, advance: (ms: number) => ((t += ms), fn?.()), active: () => fn !== undefined };
  }

  test("fires once after 10 s of a live window with no page socket", () => {
    const k = clock();
    let connected = true;
    let crashed = 0;
    watchPageSocket({ isAlive: () => true, pageConnected: () => connected, onCrash: () => crashed++, clock: k.c });
    k.advance(5000);
    connected = false;
    k.advance(1000);
    k.advance(8000);
    expect(crashed).toBe(0);
    k.advance(2000);
    expect(crashed).toBe(1);
    expect(k.active()).toBe(false);
  });

  test("a reconnect resets the timer; a dead window never counts", () => {
    const k = clock();
    let connected = false;
    let alive = true;
    let crashed = 0;
    watchPageSocket({ isAlive: () => alive, pageConnected: () => connected, onCrash: () => crashed++, clock: k.c });
    k.advance(1000);
    k.advance(8000);
    connected = true;
    k.advance(1000);
    connected = false;
    k.advance(1000);
    k.advance(8000);
    expect(crashed).toBe(0);
    alive = false;
    k.advance(20000);
    expect(crashed).toBe(0);
  });

  test("openNativeWindow starts the watch only for the fallback signal", () => {
    const worker = new FakeWorker();
    const k = clock();
    let crashed = 0;
    const h = openNativeWindow(opts, {
      createWorker: () => worker,
      native: fakeNative().native,
      crashSignal: "fallback",
      pageConnected: () => false,
      clock: k.c,
    });
    h.onCrash(() => crashed++);
    worker.emit({ type: "opened", hwnd: "9" });
    k.advance(1000);
    k.advance(10000);
    expect(crashed).toBe(1);
  });
});

describe("placement and macOS window", () => {
  test("placement maps to the rectangle and back", () => {
    const p = { x: 10, y: 20, w: 300, h: 200, maximized: true };
    const [l, t, r, b] = placementToRect(p);
    expect(rectToPlacement(l, t, r, b, true)).toEqual(p);
  });

  test("mac window runs on the next tick and implements the handle", async () => {
    const log: string[] = [];
    class Fake implements MacWebview {
      title = "";
      navigate(u: string) {
        log.push(`navigate ${u}`);
      }
      init() {}
      run() {
        log.push("run");
      }
      destroy() {
        log.push("destroy");
      }
    }
    const h = openMacWindow(opts, { Webview: Fake });
    expect(log).toEqual(["navigate http://127.0.0.1:1/"]);
    let closed = 0;
    h.onClose(() => closed++);
    await Bun.sleep(10);
    expect(log).toEqual(["navigate http://127.0.0.1:1/", "run"]);
    expect(closed).toBe(1);
  });
});

describe.skipIf(process.env.KEDALION_TEST_WINDOW !== "1" || process.platform !== "win32")("real window", () => {
  test("opens and closes", async () => {
    const h = openNativeWindow({ id: "t", url: "about:blank", title: "Kedalion test window" });
    let closed = false;
    h.onClose(() => (closed = true));
    await Bun.sleep(3000);
    h.close();
    for (let i = 0; i < 50 && !closed; i++) await Bun.sleep(100);
    expect(closed).toBe(true);
  }, 20000);
});
