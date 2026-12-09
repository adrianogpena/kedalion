// The window Worker: creates the webview-bun window, subclasses its window proc, subscribes to ProcessFailed, then run() blocks.
import { dlopen, FFIType, JSCallback, ptr, toArrayBuffer, type Pointer } from 'bun:ffi';
import { join } from 'node:path';
import { SizeHint, Webview } from 'webview-bun';
import { log, setRun } from './log.ts';
import { com, user, WM_CLOSE, WM_ENDSESSION, WM_QUERYENDSESSION, GWLP_WNDPROC } from './win32.ts';

declare const self: Worker;
const keep: unknown[] = [];

function subclass(hwnd: bigint) {
  let old = 0n;
  const names: Record<number, string> = { [WM_CLOSE]: 'WM_CLOSE', [WM_QUERYENDSESSION]: 'WM_QUERYENDSESSION', [WM_ENDSESSION]: 'WM_ENDSESSION' };
  const proc = new JSCallback(
    (h: bigint, msg: number, wp: bigint, lp: bigint) => {
      const name = names[msg];
      if (name) log('worker', name, { wParam: `0x${wp.toString(16)}`, lParam: `0x${BigInt.asUintN(64, lp).toString(16)}`, logoffFlag: Boolean(BigInt.asUintN(32, lp) & 0x80000000n) });
      return user.CallWindowProcW(old, h, msg, wp, lp);
    },
    { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
  );
  keep.push(proc);
  old = user.SetWindowLongPtrW(hwnd, GWLP_WNDPROC, BigInt(proc.ptr as number));
  log('worker', 'subclass', { oldProc: old !== 0n });
}

/** ICoreWebView2Controller::get_CoreWebView2 is slot 25, ICoreWebView2::add_ProcessFailed slot 25, ProcessFailedEventArgs::get_ProcessFailedKind slot 3. */
function subscribeProcessFailed(handle: Pointer) {
  const lib = dlopen(process.env.WEBVIEW_PATH ?? join(import.meta.dir, 'node_modules/webview-bun/build/libwebview.dll'), {
    webview_get_native_handle: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.ptr },
  });
  const controller = lib.symbols.webview_get_native_handle(handle, 2);
  if (!controller) return log('worker', 'processfailed-subscribe', { ok: false, why: 'no controller' });
  const core = Buffer.alloc(8);
  const hr1 = com(controller, 25, [FFIType.ptr], ptr(core));
  const coreWebView = Number(core.readBigUInt64LE()) as Pointer;
  if (hr1 < 0 || !coreWebView) return log('worker', 'processfailed-subscribe', { ok: false, why: 'get_CoreWebView2', hr: hr1 >>> 0 });

  const addRef = new JSCallback(() => 1, { args: [FFIType.ptr], returns: FFIType.u32 });
  const invoke = new JSCallback(
    (_this: Pointer, _sender: Pointer, args: Pointer) => {
      const kind = Buffer.alloc(4);
      const hr = com(args, 3, [FFIType.ptr], ptr(kind));
      log('worker', 'ProcessFailed', { kind: kind.readInt32LE(0), hr: hr >>> 0 });
      return 0;
    },
    { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  );
  const vtable = Buffer.alloc(32);
  const obj = Buffer.alloc(8);
  // QueryInterface hands back the object itself (the handler is only asked for IUnknown or its own interface).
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
  keep.push(qiSelf, addRef, invoke, vtable, obj, lib);
  const token = Buffer.alloc(8);
  const hr2 = com(coreWebView, 25, [FFIType.ptr, FFIType.ptr], ptr(obj), ptr(token));
  log('worker', 'processfailed-subscribe', { ok: hr2 >= 0, hr: hr2 >>> 0 });
}

self.onmessage = (e: MessageEvent<{ url: string; title: string; run: string }>) => {
  setRun(e.data.run);
  const webview = new Webview(false, { width: 640, height: 400, hint: SizeHint.NONE });
  if (!webview.unsafeHandle) {
    self.postMessage({ error: 'no webview handle (WebView2 failed to start)' });
    process.exit(1);
  }
  const hwnd = BigInt(webview.unsafeWindowHandle as number);
  webview.title = e.data.title;
  log('worker', 'window', { hwnd: hwnd.toString(), isWindow: user.IsWindow(hwnd), unsafeWindowHandle: hwnd !== 0n });
  subclass(hwnd);
  try {
    subscribeProcessFailed(webview.unsafeHandle as Pointer);
  } catch (err) {
    log('worker', 'processfailed-subscribe', { ok: false, why: String(err) });
  }
  webview.navigate(e.data.url);
  self.postMessage({ hwnd: hwnd.toString() });
  webview.run();
  log('worker', 'run-returned');
  self.postMessage({ closed: true });
};
