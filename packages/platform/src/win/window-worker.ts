// One native window per Worker: Webview.run() blocks the thread until the window closes, and a blocked Worker receives no
// further messages. So the main thread talks to a running window through FFI on the window handle (title, focus, close)
// and the shared control buffer (zoom, end-of-session answers); this Worker only reports events upwards.
import { isMainThread } from "bun";
import { FFIType, JSCallback, dlopen, type Pointer } from "bun:ffi";
import type { WindowPlacement } from "../shell-host";
import { SLOT_ZOOM_SEQ, installWindowProc, type ProcHooks } from "./end-of-session";
import { realNative } from "./window";
import { CRASH_KINDS, setWebviewZoom, subscribeProcessFailed } from "./webview-zoom";

export interface OpenRequest {
  type: "open";
  id: string;
  url: string;
  title: string;
  icon?: string;
  placement?: WindowPlacement;
  debug?: boolean;
  /** JS run before every page load. */
  init?: string;
  /** Shared control buffer (zoom, end-of-session answers). */
  control: SharedArrayBuffer;
  /** Route WM_QUERYENDSESSION / WM_ENDSESSION to the main thread. */
  endSession: boolean;
  /** A user close is reported and refused unless the main thread set the force flag. */
  guardClose?: boolean;
}

export type WorkerEvent =
  | { type: "opened"; hwnd: string }
  | { type: "close-requested"; placement?: WindowPlacement }
  | { type: "closed" }
  | { type: "crashed"; kind: number }
  | { type: "end-session-query" }
  | { type: "end-session-end"; confirmed: boolean }
  | { type: "error"; message: string };

export interface WebviewLike {
  readonly unsafeHandle: unknown;
  readonly unsafeWindowHandle: unknown;
  title: string;
  navigate(url: string): void;
  init(js: string): void;
  run(): void;
}

export type WebviewCtor = new (debug: boolean, size: { width: number; height: number; hint: number }) => WebviewLike;

export interface WorkerNative {
  show(hwnd: bigint): void;
  setIcon(hwnd: bigint, path: string): void;
  getPlacement(hwnd: bigint): WindowPlacement | undefined;
  setPlacement(hwnd: bigint, p: WindowPlacement): void;
  /** Calls `cb` on the window's thread every `ms` while its message loop runs. Returns a stop function. */
  setTimer(hwnd: bigint, ms: number, cb: () => void): () => void;
  installProc(hwnd: bigint, hooks: ProcHooks): void;
  subscribeCrash(handle: Pointer, cb: (kind: number) => void): boolean;
  setZoom(handle: Pointer, factor: number): void;
}

const DEFAULT_SIZE = { w: 1280, h: 820 };
const MAILBOX_MS = 100;

export function realWorkerNative(): WorkerNative {
  const base = realNative();
  return {
    show: (h) => base.show(h),
    setIcon: (h, p) => base.setIcon(h, p),
    getPlacement: (h) => base.getPlacement(h),
    setPlacement: (h, p) => base.setPlacement(h, p),
    setTimer(hwnd, ms, cb) {
      const user = dlopen("user32.dll", {
        SetTimer: { args: [FFIType.u64, FFIType.u64, FFIType.u32, FFIType.ptr], returns: FFIType.u64 },
        KillTimer: { args: [FFIType.u64, FFIType.u64], returns: FFIType.i32 },
      }).symbols;
      const proc = new JSCallback(cb, { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.u32], returns: FFIType.void });
      user.SetTimer(hwnd, 1n, ms, proc.ptr as Pointer);
      return () => {
        user.KillTimer(hwnd, 1n);
        proc.close();
      };
    },
    installProc: (h, hooks) => installWindowProc(h, hooks),
    subscribeCrash: (handle, cb) => subscribeProcessFailed(handle, cb),
    setZoom: (handle, f) => setWebviewZoom(handle, f),
  };
}

/** The Worker's job. Blocks in `run()` until the window closes. */
export function runWindow(req: OpenRequest, deps: { Webview: WebviewCtor; native: WorkerNative; post(e: WorkerEvent): void }): void {
  const { native, post } = deps;
  const size = req.placement ?? { ...DEFAULT_SIZE, x: 0, y: 0, maximized: false };
  const webview = new deps.Webview(req.debug ?? false, { width: size.w, height: size.h, hint: 0 });
  if (!webview.unsafeHandle) {
    // WebView2 failed to start, e.g. its profile folder is still locked by msedgewebview2.exe of a killed run.
    post({ type: "error", message: "Could not create the window (WebView2 failed to start)." });
    return;
  }
  const hwnd = BigInt(webview.unsafeWindowHandle as number);
  // Started through `bun run`, the process starts hidden and the library's own show is swallowed.
  native.show(hwnd);
  if (req.icon) native.setIcon(hwnd, req.icon);
  if (req.placement) native.setPlacement(hwnd, req.placement);
  webview.title = req.title;
  if (req.init) webview.init(req.init);

  native.installProc(hwnd, {
    onClose: () => post({ type: "close-requested", placement: native.getPlacement(hwnd) }),
    guardClose: req.guardClose ? { control: req.control } : undefined,
    endSession: req.endSession ? { control: req.control, post: (m) => post(m) } : undefined,
  });
  native.subscribeCrash(webview.unsafeHandle as Pointer, (kind) => {
    if (CRASH_KINDS.includes(kind)) post({ type: "crashed", kind });
  });

  const flags = new Int32Array(req.control);
  const zoom = new Float64Array(req.control, 8, 1);
  let seenZoom = Atomics.load(flags, SLOT_ZOOM_SEQ);
  const stopTimer = native.setTimer(hwnd, MAILBOX_MS, () => {
    const seq = Atomics.load(flags, SLOT_ZOOM_SEQ);
    if (seq === seenZoom) return;
    seenZoom = seq;
    native.setZoom(webview.unsafeHandle as Pointer, zoom[0] as number);
  });

  webview.navigate(req.url);
  post({ type: "opened", hwnd: hwnd.toString() });
  webview.run();
  stopTimer();
  post({ type: "closed" });
}

declare const self: Worker;

if (!isMainThread) {
  // Imported by a variable specifier: webview-bun ships .ts sources that do not typecheck under this repo's settings.
  const specifier = "webview-bun";
  self.onmessage = async (e: MessageEvent<OpenRequest>) => {
    if (e.data.type !== "open") return;
    const { Webview } = (await import(specifier)) as { Webview: WebviewCtor };
    runWindow(e.data, { Webview, native: realWorkerNative(), post: (m) => self.postMessage(m) });
  };
}
