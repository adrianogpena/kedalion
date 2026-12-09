// WebView2 access through webview-bun's native handle (S1: webview_get_native_handle(handle, 2) is the controller).
// Call these on the window's own thread. Windows only.
import { CFunction, FFIType, JSCallback, dlopen, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";
// @ts-expect-error a native library imported as a file path, as webview-bun does
import bundledLib from "webview-bun/build/libwebview.dll" with { type: "file" };

const BROWSER_CONTROLLER = 2;
/** ICoreWebView2Controller vtable: IUnknown (3), get/put_IsVisible, get/put_Bounds, get_ZoomFactor, put_ZoomFactor. */
const PUT_ZOOM_FACTOR = 8;
/** ICoreWebView2Controller::get_CoreWebView2, ICoreWebView2::add_ProcessFailed, ProcessFailedEventArgs::get_ProcessFailedKind. */
const GET_CORE_WEBVIEW2 = 25;
const ADD_PROCESS_FAILED = 25;
const GET_PROCESS_FAILED_KIND = 3;

/** COM_PROCESS_FAILED_KIND values after which the page is gone: browser process exited, render process exited. */
export const CRASH_KINDS: readonly number[] = [0, 1];

const keep: unknown[] = [];

function lib() {
  return dlopen((process.env.WEBVIEW_PATH as string | undefined) ?? (bundledLib as string), {
    webview_get_native_handle: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.ptr },
  });
}

function com(obj: Pointer, slot: number, types: FFIType[], ...args: unknown[]): number {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, slot * 8) as Pointer;
  return (CFunction({ ptr: fn, args: [FFIType.ptr, ...types], returns: FFIType.i32 }) as unknown as (...a: unknown[]) => number)(obj, ...args);
}

/** Sets the zoom of the webview `handle` (webview-bun's `unsafeHandle`). */
export function setWebviewZoom(handle: Pointer, factor: number): void {
  if (process.platform !== "win32" || !Number.isFinite(factor) || factor <= 0) return;
  const l = lib();
  try {
    const controller = l.symbols.webview_get_native_handle(handle, BROWSER_CONTROLLER) as Pointer | null;
    if (!controller) return;
    const vtable = read.ptr(controller, 0) as Pointer;
    const put = CFunction({ ptr: read.ptr(vtable, PUT_ZOOM_FACTOR * 8) as Pointer, args: [FFIType.ptr, FFIType.f64], returns: FFIType.i32 });
    put(controller, factor);
  } finally {
    l.close();
  }
}

/**
 * Subscribes to ICoreWebView2::ProcessFailed (S1: fires after the msedgewebview2 child is killed; the window handle stays
 * alive and run() does not return). The handler is a hand-built COM object; `onFailed(kind)` runs on this thread.
 * Returns false when the subscription could not be made.
 */
export function subscribeProcessFailed(handle: Pointer, onFailed: (kind: number) => void): boolean {
  if (process.platform !== "win32") return false;
  const l = lib();
  const controller = l.symbols.webview_get_native_handle(handle, BROWSER_CONTROLLER) as Pointer | null;
  if (!controller) return false;
  const core = Buffer.alloc(8);
  if (com(controller, GET_CORE_WEBVIEW2, [FFIType.ptr], ptr(core)) < 0) return false;
  const coreWebView = Number(core.readBigUInt64LE()) as Pointer;
  if (!coreWebView) return false;

  const addRef = new JSCallback(() => 1, { args: [FFIType.ptr], returns: FFIType.u32 });
  const invoke = new JSCallback(
    (_this: Pointer, _sender: Pointer, args: Pointer) => {
      const kind = Buffer.alloc(4);
      if (com(args, GET_PROCESS_FAILED_KIND, [FFIType.ptr], ptr(kind)) >= 0) onFailed(kind.readInt32LE(0));
      return 0;
    },
    { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  );
  const vtable = Buffer.alloc(32);
  const obj = Buffer.alloc(8);
  // QueryInterface hands back the object itself: the handler is only asked for IUnknown or its own interface.
  const qiSelf = new JSCallback(
    (_this: Pointer, _iid: Pointer, out: Pointer) => {
      new DataView(toArrayBuffer(out, 0, 8)).setBigUint64(0, BigInt(ptr(obj)), true);
      return 0;
    },
    { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  );
  vtable.writeBigUInt64LE(BigInt(qiSelf.ptr as number), 0);
  vtable.writeBigUInt64LE(BigInt(addRef.ptr as number), 8);
  vtable.writeBigUInt64LE(BigInt(addRef.ptr as number), 16);
  vtable.writeBigUInt64LE(BigInt(invoke.ptr as number), 24);
  obj.writeBigUInt64LE(BigInt(ptr(vtable)), 0);
  keep.push(qiSelf, addRef, invoke, vtable, obj, l);
  const token = Buffer.alloc(8);
  return com(coreWebView, ADD_PROCESS_FAILED, [FFIType.ptr, FFIType.ptr], ptr(obj), ptr(token)) >= 0;
}
