// Windows known folders through SHGetKnownFolderPath (bun:ffi).

// FOLDERID_Downloads {374DE290-123F-4565-9164-39C4925E467B}
const FOLDERID_DOWNLOADS = [0x374de290, 0x123f, 0x4565, 0x91, 0x64, 0x39, 0xc4, 0x92, 0x5e, 0x46, 0x7b] as const;

function guidBytes(g: readonly number[]): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(g[0]!, 0);
  b.writeUInt16LE(g[1]!, 4);
  b.writeUInt16LE(g[2]!, 6);
  for (let i = 0; i < 8; i++) b.writeUInt8(g[3 + i]!, 8 + i);
  return b;
}

/** The user's Downloads folder, or null when the call fails (or off Windows). */
export function windowsDownloads(): string | null {
  if (process.platform !== "win32") return null;
  try {
    const { dlopen, FFIType, ptr, toArrayBuffer } = require("bun:ffi") as typeof import("bun:ffi");
    const shell32 = dlopen("shell32.dll", {
      SHGetKnownFolderPath: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
    const ole32 = dlopen("ole32.dll", { CoTaskMemFree: { args: [FFIType.ptr], returns: FFIType.void } });
    const kernel32 = dlopen("kernel32.dll", { lstrlenW: { args: [FFIType.ptr], returns: FFIType.i32 } });
    const out = Buffer.alloc(8);
    const hr = shell32.symbols.SHGetKnownFolderPath(ptr(guidBytes(FOLDERID_DOWNLOADS)), 0, null, ptr(out));
    const at = Number(out.readBigUInt64LE(0)) as import("bun:ffi").Pointer;
    if (hr !== 0 || !at) return null;
    try {
      const len = kernel32.symbols.lstrlenW(at);
      return Buffer.from(toArrayBuffer(at, 0, len * 2)).toString("utf16le");
    } finally {
      ole32.symbols.CoTaskMemFree(at);
    }
  } catch {
    return null;
  }
}
