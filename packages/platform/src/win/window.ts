// Main-thread side of a Windows window: starts the window Worker, speaks its protocol and implements WindowHandle.
import { FFIType, dlopen, ptr } from "bun:ffi";
import type { EndOfSessionDispatcher } from "../end-of-session";
import type { OpenWindowOptions, WindowHandle, WindowPlacement } from "../shell-host";
import { showError } from "../show-error";
import { APP_ID } from "./toast";
import { SLOT_FORCE_CLOSE, SLOT_ZOOM_SEQ, WM_CLOSE, answerEnd, answerQuery, createControl } from "./end-of-session";
import type { OpenRequest, WorkerEvent } from "./window-worker";

/** Which signal raises onCrash. S1 saw WebView2 ProcessFailed fire, so that is shipped; "fallback" is the R6 socket timer. */
export type CrashSignal = "processfailed" | "fallback";
export const CRASH_SIGNAL: CrashSignal = "processfailed";
export const CRASH_FALLBACK_MS = 10_000;

export interface WindowNative {
  show(hwnd: bigint): void;
  hide?(hwnd: bigint): void;
  focus(hwnd: bigint): void;
  isWindow(hwnd: bigint): boolean;
  /** Posts WM_CLOSE (the same path as the close button). */
  close(hwnd: bigint): void;
  setTitle(hwnd: bigint, title: string): void;
  setIcon(hwnd: bigint, path: string): void;
  getPlacement(hwnd: bigint): WindowPlacement | undefined;
  setPlacement(hwnd: bigint, p: WindowPlacement): void;
}

// WINDOWPLACEMENT: length, flags, showCmd, ptMinPosition(2), ptMaxPosition(2), rcNormalPosition(4), all 32-bit.
const PLACEMENT_INTS = 11;
const SW_SHOWNORMAL = 1;
const SW_SHOWMAXIMIZED = 3;
const SW_SHOW = 5;
const WPF_RESTORETOMAXIMIZED = 2;
const WM_SETICON = 0x80;
const IMAGE_ICON = 1;
const LR_LOADFROMFILE_DEFAULTSIZE = 0x50;

export function placementToRect(p: WindowPlacement): [number, number, number, number] {
  return [p.x, p.y, p.x + p.w, p.y + p.h];
}

export function rectToPlacement(left: number, top: number, right: number, bottom: number, maximized: boolean): WindowPlacement {
  return { x: left, y: top, w: right - left, h: bottom - top, maximized };
}

let cached: WindowNative | undefined;

/** The real Win32 calls, opened on first use. */
export function realNative(): WindowNative {
  if (cached) return cached;
  const { u64, i32, u32, i64, ptr: p } = FFIType;
  const user = dlopen("user32.dll", {
    ShowWindow: { args: [u64, i32], returns: i32 },
    IsWindow: { args: [u64], returns: i32 },
    SetForegroundWindow: { args: [u64], returns: i32 },
    PostMessageW: { args: [u64, u32, u64, i64], returns: i32 },
    SendMessageW: { args: [u64, u32, u64, i64], returns: i64 },
    SetWindowTextW: { args: [u64, p], returns: i32 },
    GetWindowPlacement: { args: [u64, p], returns: i32 },
    SetWindowPlacement: { args: [u64, p], returns: i32 },
    LoadImageW: { args: [u64, p, u32, i32, i32, u32], returns: u64 },
  }).symbols;
  const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
  // The taskbar matches a pinned item and the shortcut's icon by this id; without it the process is grouped under the host exe. `dev:window` has its own id so it does not take the installed app's icon.
  try {
    const shell = dlopen("shell32.dll", { SetCurrentProcessExplicitAppUserModelID: { args: [p], returns: i32 } }).symbols;
    shell.SetCurrentProcessExplicitAppUserModelID(ptr(wide(process.env.KEDALION_DEV_WINDOW === "1" ? "Kedalion.Dev" : APP_ID)));
  } catch {
    // best effort: the windows still work with the icon set on each one
  }
  cached = {
    show: (h) => void user.ShowWindow(h, SW_SHOW),
    hide: (h) => void user.ShowWindow(h, 0),
    focus: (h) => void user.SetForegroundWindow(h),
    isWindow: (h) => user.IsWindow(h) !== 0,
    close: (h) => void user.PostMessageW(h, WM_CLOSE, 0n, 0n),
    setTitle: (h, t) => void user.SetWindowTextW(h, ptr(wide(t))),
    setIcon(h, path) {
      const icon = user.LoadImageW(0n, ptr(wide(path)), IMAGE_ICON, 0, 0, LR_LOADFROMFILE_DEFAULTSIZE);
      if (!icon) return;
      user.SendMessageW(h, WM_SETICON, 0n, BigInt.asIntN(64, icon));
      user.SendMessageW(h, WM_SETICON, 1n, BigInt.asIntN(64, icon));
    },
    getPlacement(h) {
      const buf = new Int32Array(PLACEMENT_INTS);
      buf[0] = PLACEMENT_INTS * 4;
      if (!user.GetWindowPlacement(h, ptr(buf))) return undefined;
      const maximized = buf[2] === SW_SHOWMAXIMIZED || ((buf[1] as number) & WPF_RESTORETOMAXIMIZED) !== 0;
      return rectToPlacement(buf[7] as number, buf[8] as number, buf[9] as number, buf[10] as number, maximized);
    },
    setPlacement(h, pl) {
      const buf = new Int32Array(PLACEMENT_INTS);
      buf[0] = PLACEMENT_INTS * 4;
      buf[2] = pl.maximized ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
      [buf[7], buf[8], buf[9], buf[10]] = placementToRect(pl);
      user.SetWindowPlacement(h, ptr(buf));
    },
  };
  return cached;
}

export interface WorkerLike {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", cb: (e: { data: WorkerEvent }) => void): void;
  addEventListener(type: "error", cb: (e: { message?: string }) => void): void;
  terminate(): void;
}

export interface NativeWindowDeps {
  createWorker?: () => WorkerLike;
  native?: WindowNative;
  /** Set when end-of-session goes through windows (see startEndOfSession's `viaWindows`). */
  endOfSession?: EndOfSessionDispatcher;
  /** Only used with CRASH_SIGNAL "fallback": whether the page's socket to the server is connected. */
  pageConnected?: () => boolean;
  crashSignal?: CrashSignal;
  clock?: CrashClock;
  /** Script run before every page load. */
  init?: string;
  debug?: boolean;
}

export interface CrashClock {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(t: unknown): void;
}

const realClock: CrashClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>),
};

/**
 * R6 fallback: a window that IsWindow reports alive but whose page socket has been gone for `graceMs` is a webview crash.
 * Fires once. Returns a stop function.
 */
export function watchPageSocket(
  deps: { isAlive(): boolean; pageConnected(): boolean; onCrash(): void; graceMs?: number; pollMs?: number; clock?: CrashClock },
): () => void {
  const clock = deps.clock ?? realClock;
  const grace = deps.graceMs ?? CRASH_FALLBACK_MS;
  let goneSince: number | undefined;
  const timer = clock.setInterval(() => {
    if (!deps.isAlive() || deps.pageConnected()) {
      goneSince = undefined;
      return;
    }
    goneSince ??= clock.now();
    if (clock.now() - goneSince >= grace) {
      clock.clearInterval(timer);
      deps.onCrash();
    }
  }, deps.pollMs ?? 1000);
  return () => clock.clearInterval(timer);
}

function defaultWorker(): WorkerLike {
  return new Worker(new URL("./window-worker.ts", import.meta.url).href) as unknown as WorkerLike;
}

export function openNativeWindow(opts: OpenWindowOptions, deps: NativeWindowDeps = {}): WindowHandle {
  const native = deps.native ?? realNative();
  const worker = (deps.createWorker ?? defaultWorker)();
  const control = createControl();
  const viaWindows = deps.endOfSession !== undefined;
  const closeCbs: Array<() => void> = [];
  const crashCbs: Array<() => void> = [];
  const requestCbs: Array<() => void> = [];
  const guard = opts.guardClose === true;
  let forced = false;
  let hwnd = 0n;
  let title = opts.title;
  let last: WindowPlacement = opts.placement ?? { x: 0, y: 0, w: 1280, h: 820, maximized: false };
  let closeWanted = false;
  let closed = false;
  let stopWatch = () => {};

  const finish = () => {
    if (closed) return;
    closed = true;
    stopWatch();
    for (const cb of closeCbs) cb();
    worker.terminate();
  };

  worker.addEventListener("message", (e) => {
    const m = e.data;
    switch (m.type) {
      case "opened":
        hwnd = BigInt(m.hwnd);
        native.setTitle(hwnd, title);
        if (closeWanted) native.close(hwnd);
        if ((deps.crashSignal ?? CRASH_SIGNAL) === "fallback" && deps.pageConnected) {
          stopWatch = watchPageSocket({
            isAlive: () => native.isWindow(hwnd),
            pageConnected: deps.pageConnected,
            clock: deps.clock,
            onCrash: () => crashCbs.forEach((cb) => cb()),
          });
        }
        break;
      case "close-requested":
        if (m.placement) last = m.placement;
        if (guard && !forced) for (const cb of requestCbs) cb();
        break;
      case "closed":
        finish();
        break;
      case "crashed":
        crashCbs.forEach((cb) => cb());
        break;
      case "end-session-query":
        if (deps.endOfSession) void answerQuery(control, deps.endOfSession);
        break;
      case "end-session-end":
        if (deps.endOfSession) void answerEnd(control, deps.endOfSession, m.confirmed);
        break;
      case "error":
        showError(title, m.message);
        finish();
        break;
    }
  });
  worker.addEventListener("error", (e) => {
    showError(title, `Window failed: ${e.message ?? "unknown error"}`);
    finish();
  });

  const request: OpenRequest = {
    type: "open",
    id: opts.id,
    url: opts.url,
    title,
    icon: opts.icon,
    placement: opts.placement,
    debug: deps.debug,
    init: deps.init,
    control,
    endSession: viaWindows,
    guardClose: guard,
    frameless: opts.frameless,
  };
  worker.postMessage(request);

  return {
    id: opts.id,
    focus: () => hwnd && native.focus(hwnd),
    show: () => hwnd && native.show(hwnd),
    hide: () => hwnd && native.hide?.(hwnd),
    close() {
      if (closed) return;
      forced = true;
      Atomics.store(new Int32Array(control), SLOT_FORCE_CLOSE, 1);
      if (hwnd) native.close(hwnd);
      else closeWanted = true;
    },
    setTitle(t) {
      title = t;
      if (hwnd) native.setTitle(hwnd, t);
    },
    setZoom(factor) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      new Float64Array(control, 8, 1)[0] = factor;
      Atomics.add(new Int32Array(control), SLOT_ZOOM_SEQ, 1);
    },
    placement() {
      if (hwnd && !closed) last = native.getPlacement(hwnd) ?? last;
      return last;
    },
    onClose(cb) {
      if (closed) cb();
      else closeCbs.push(cb);
    },
    onCloseRequest(cb) {
      requestCbs.push(cb);
    },
    onCrash(cb) {
      crashCbs.push(cb);
    },
  };
}
