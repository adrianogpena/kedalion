// The console control handler as an end-of-session source (alternative to the window proc; see end-of-session.ts).
import { FFIType, JSCallback, dlopen, type Pointer } from "bun:ffi";
import type { EndOfSessionDispatcher } from "../end-of-session";

export const CTRL_LOGOFF_EVENT = 5;
export const CTRL_SHUTDOWN_EVENT = 6;

export interface ConsoleCtrlDeps {
  /** Registers `cb` as the handler; returns the unregister function. Default: SetConsoleCtrlHandler. */
  register?: (cb: (type: number) => number) => () => void;
}

function registerNative(cb: (type: number) => number): () => void {
  const kernel = dlopen("kernel32.dll", {
    SetConsoleCtrlHandler: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  }).symbols;
  const callback = new JSCallback(cb, { args: [FFIType.u32], returns: FFIType.i32, threadsafe: true });
  kernel.SetConsoleCtrlHandler(callback.ptr as Pointer, 1);
  return () => {
    kernel.SetConsoleCtrlHandler(callback.ptr as Pointer, 0);
    callback.close();
  };
}

/**
 * Logoff and shutdown arrive as CTRL_LOGOFF_EVENT / CTRL_SHUTDOWN_EVENT on a system thread with no query phase,
 * so the query runs first and its answer becomes `end(confirmed)`. The handler returns at once (handled).
 */
export function startConsoleCtrl(dispatcher: EndOfSessionDispatcher, deps: ConsoleCtrlDeps = {}): () => void {
  const register = deps.register ?? registerNative;
  return register((type) => {
    if (type !== CTRL_LOGOFF_EVENT && type !== CTRL_SHUTDOWN_EVENT) return 0;
    void dispatcher.query().then((ok) => dispatcher.end(ok));
    return 1;
  });
}
