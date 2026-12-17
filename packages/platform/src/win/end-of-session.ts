// The "window" end-of-session source. WM_QUERYENDSESSION / WM_ENDSESSION arrive on the window Worker's thread (S1) and
// must be answered there, synchronously, while the answer comes from the main thread (the quit guard). The two threads
// share a small SharedArrayBuffer: the Worker posts a message, then blocks on Atomics.wait until the main thread answers.
import { FFIType, JSCallback, dlopen, toArrayBuffer, type Pointer } from "bun:ffi";
import { QUERY_BUDGET_MS, type EndOfSessionDispatcher } from "../end-of-session";

export const WM_CLOSE = 0x10;
export const WM_QUERYENDSESSION = 0x11;
export const WM_ENDSESSION = 0x16;
export const WM_NCCALCSIZE = 0x83;
const WM_GETMINMAXINFO = 0x24;
const GWLP_WNDPROC = -4;
const SM_CYSIZEFRAME = 33;
const SM_CXPADDEDBORDER = 92;

/** Int32 slots of the shared control buffer; the zoom factor (Float64) sits at byte 8. */
export const SLOT_QUERY = 0;
export const SLOT_ZOOM_SEQ = 1;
export const SLOT_FORCE_CLOSE = 4;
export const SLOT_END_ACK = 5;
export const QUERY_PENDING = 0;
export const QUERY_ALLOW = 1;
export const QUERY_VETO = 2;
export const CONTROL_BYTES = 32;

export function createControl(): SharedArrayBuffer {
  return new SharedArrayBuffer(CONTROL_BYTES);
}

/** Main thread: the Worker reported a query. Runs it and releases the blocked Worker. */
export async function answerQuery(control: SharedArrayBuffer, dispatcher: EndOfSessionDispatcher): Promise<void> {
  const flags = new Int32Array(control);
  const ok = await dispatcher.query();
  Atomics.store(flags, SLOT_QUERY, ok ? QUERY_ALLOW : QUERY_VETO);
  Atomics.notify(flags, SLOT_QUERY);
}

/** Main thread: the Worker reported WM_ENDSESSION. Runs `end` and releases the Worker, which waits so the process outlives it. */
export async function answerEnd(control: SharedArrayBuffer, dispatcher: EndOfSessionDispatcher, confirmed: boolean): Promise<void> {
  const flags = new Int32Array(control);
  try {
    await dispatcher.end(confirmed);
  } finally {
    Atomics.store(flags, SLOT_END_ACK, 1);
    Atomics.notify(flags, SLOT_END_ACK);
  }
}

export interface ProcHooks {
  onClose(): void;
  /** A WM_CLOSE returns 0 (the window stays) unless `handle.close()` set SLOT_FORCE_CLOSE in this buffer. */
  guardClose?: { control: SharedArrayBuffer };
  /** Hides the title bar: the client area starts at the top of the window (the page draws its own window buttons). */
  frameless?: boolean;
  /** Smallest size, in pixels, the user can drag the window to. */
  minSize?: { w: number; h: number };
  /** Present only when end-of-session is routed through windows. */
  endSession?: { control: SharedArrayBuffer; post(msg: { type: "end-session-query" } | { type: "end-session-end"; confirmed: boolean }): void };
}

const keep: unknown[] = [];

/** Worker thread: subclasses the window proc. WM_CLOSE passes through after `onClose` (unless guarded); the session messages wait for the main thread. */
export function installWindowProc(hwnd: bigint, hooks: ProcHooks): void {
  const user = dlopen("user32.dll", {
    SetWindowLongPtrW: { args: [FFIType.u64, FFIType.i32, FFIType.u64], returns: FFIType.u64 },
    CallWindowProcW: { args: [FFIType.u64, FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
    IsZoomed: { args: [FFIType.u64], returns: FFIType.i32 },
    GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  }).symbols;
  let old = 0n;
  const proc = new JSCallback(
    (h: bigint, msg: number, wp: bigint, lp: bigint) => {
      try {
        if (msg === WM_CLOSE) {
          hooks.onClose();
          if (hooks.guardClose && Atomics.load(new Int32Array(hooks.guardClose.control), SLOT_FORCE_CLOSE) === 0) return 0n;
        } else if (msg === WM_NCCALCSIZE && hooks.frameless && wp !== 0n) {
          // The default proc insets the client area for the frame and the title bar; put the top back. A maximized window
          // overhangs the screen by its frame, so there the top keeps that inset.
          const rect = new Int32Array(toArrayBuffer(Number(lp) as Pointer, 0, 16));
          const top = rect[1] as number;
          const result = user.CallWindowProcW(old, h, msg, wp, lp);
          rect[1] = user.IsZoomed(h) !== 0 ? top + user.GetSystemMetrics(SM_CYSIZEFRAME) + user.GetSystemMetrics(SM_CXPADDEDBORDER) : top;
          return result;
        } else if (msg === WM_GETMINMAXINFO && hooks.minSize) {
          // MINMAXINFO: ptReserved, ptMaxSize, ptMaxPosition, ptMinTrackSize (ints 6 and 7), ptMaxTrackSize.
          const result = user.CallWindowProcW(old, h, msg, wp, lp);
          const info = new Int32Array(toArrayBuffer(Number(lp) as Pointer, 0, 40));
          info[6] = hooks.minSize.w;
          info[7] = hooks.minSize.h;
          return result;
        } else if (msg === WM_QUERYENDSESSION && hooks.endSession) {
          const flags = new Int32Array(hooks.endSession.control);
          Atomics.store(flags, SLOT_QUERY, QUERY_PENDING);
          hooks.endSession.post({ type: "end-session-query" });
          Atomics.wait(flags, SLOT_QUERY, QUERY_PENDING, QUERY_BUDGET_MS);
          return Atomics.load(flags, SLOT_QUERY) === QUERY_VETO ? 0n : 1n;
        } else if (msg === WM_ENDSESSION && hooks.endSession) {
          const flags = new Int32Array(hooks.endSession.control);
          Atomics.store(flags, SLOT_END_ACK, 0);
          hooks.endSession.post({ type: "end-session-end", confirmed: wp !== 0n });
          Atomics.wait(flags, SLOT_END_ACK, 0, QUERY_BUDGET_MS);
          return 0n;
        }
      } catch {
        // the default proc still runs
      }
      return user.CallWindowProcW(old, h, msg, wp, lp);
    },
    { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
  );
  keep.push(proc);
  old = user.SetWindowLongPtrW(hwnd, GWLP_WNDPROC, BigInt(proc.ptr as number));
}
