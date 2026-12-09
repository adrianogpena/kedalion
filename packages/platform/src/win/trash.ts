// Recycle Bin move in-process through SHFileOperationW (a PowerShell/C# child set off antivirus alarms).
import { win32 } from "node:path";

const FO_DELETE = 3;
const FOF_SILENT = 0x4;
const FOF_NOCONFIRMATION = 0x10;
const FOF_ALLOWUNDO = 0x40;
const FOF_NOERRORUI = 0x400;
const FOF_WANTNUKEWARNING = 0x4000;

let lib: ReturnType<typeof open> | null = null;

function open() {
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  return dlopen("shell32.dll", { SHFileOperationW: { args: [FFIType.ptr], returns: FFIType.i32 } });
}

/** Moves one absolute path to the Recycle Bin; throws Error with the reason on failure. */
export function windowsTrash(path: string): void {
  if (!win32.isAbsolute(path) || /[*?]/.test(path)) throw new Error(`Not an absolute path: ${path}`);
  const { ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { symbols } = (lib ??= open());
  const from = Buffer.from(`${path}\0\0`, "utf16le");
  // SHFILEOPSTRUCTW (x64): hwnd@0, wFunc@8, pFrom@16, pTo@24, fFlags@32, fAnyOperationsAborted@36.
  const op = Buffer.alloc(56);
  op.writeUInt32LE(FO_DELETE, 8);
  op.writeBigUInt64LE(BigInt(ptr(from)), 16);
  op.writeUInt16LE(FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_WANTNUKEWARNING, 32);
  const result = symbols.SHFileOperationW(ptr(op));
  if (result !== 0) throw new Error(`SHFileOperation failed with code 0x${result.toString(16)}`);
  if (op.readInt32LE(36) !== 0) throw new Error("Cancelled.");
}
