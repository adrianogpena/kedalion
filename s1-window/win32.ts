import { CFunction, dlopen, FFIType, ptr, read, type Pointer } from 'bun:ffi';

const { i32, u32, u64, i64, pointer } = FFIType;

export const WM_CLOSE = 0x10;
export const WM_QUERYENDSESSION = 0x11;
export const WM_ENDSESSION = 0x16;
export const ENDSESSION_LOGOFF = 0x80000000;
export const GWLP_WNDPROC = -4;

export const user = dlopen('user32.dll', {
  SetWindowLongPtrW: { args: [u64, i32, u64], returns: u64 },
  CallWindowProcW: { args: [u64, u64, u32, u64, i64], returns: i64 },
  PostMessageW: { args: [u64, u32, u64, i64], returns: i32 },
  SendMessageTimeoutW: { args: [u64, u32, u64, i64, u32, u32, pointer], returns: i64 },
  IsWindow: { args: [u64], returns: i32 },
  FindWindowW: { args: [pointer, pointer], returns: u64 },
}).symbols;

export const kernel = dlopen('kernel32.dll', {
  GetTickCount64: { args: [], returns: u64 },
  SetConsoleCtrlHandler: { args: [pointer, i32], returns: i32 },
}).symbols;

export const wide = (s: string) => Buffer.from(`${s}\0`, 'utf16le');

/** Calls slot `slot` of the COM object `obj`; returns the HRESULT. */
export function com(obj: Pointer, slot: number, types: FFIType[], ...args: unknown[]): number {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, slot * 8) as Pointer;
  return (CFunction({ ptr: fn, args: [pointer, ...types], returns: i32 }) as (...a: unknown[]) => number)(obj, ...args);
}

export { ptr, read };
