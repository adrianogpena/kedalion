// Windows DPAPI (CryptProtectData / CryptUnprotectData) over bun:ffi.

const CRYPTPROTECT_UI_FORBIDDEN = 0x1;
let lib: ReturnType<typeof open> | null = null;

function open() {
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  // (pDataIn, szDataDescr | ppszDataDescr, pOptionalEntropy, pvReserved, pPromptStruct, dwFlags, pDataOut)
  const sig = { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 } as const;
  const crypt32 = dlopen("crypt32.dll", { CryptProtectData: sig, CryptUnprotectData: sig });
  const kernel32 = dlopen("kernel32.dll", { LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr } });
  return { ...crypt32.symbols, ...kernel32.symbols };
}

/** A DATA_BLOB (x64: u32 cbData, 4 bytes padding, ptr pbData) over `data`; keep `data` alive during the call. */
function blobOf(data: Uint8Array, size = data.length): Buffer {
  const { ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const blob = Buffer.alloc(16);
  blob.writeUInt32LE(size, 0);
  blob.writeBigUInt64LE(BigInt(ptr(data)), 8);
  return blob;
}

/** CryptProtectData (`protect`) or CryptUnprotectData over `data`; null when the call fails. */
export function dpapi(protect: boolean, data: Uint8Array, entropy: Uint8Array): Buffer | null {
  const { toArrayBuffer } = require("bun:ffi") as typeof import("bun:ffi");
  const l = (lib ??= open());
  const input = data.length ? data : new Uint8Array(1);
  const inBlob = blobOf(input, data.length);
  const entropyBlob = blobOf(entropy);
  const out = Buffer.alloc(16);
  const call = protect ? l.CryptProtectData : l.CryptUnprotectData;
  const ok = call(inBlob, null, entropyBlob, null, null, CRYPTPROTECT_UI_FORBIDDEN, out);
  void [input, entropy];
  if (!ok) return null;
  const size = out.readUInt32LE(0);
  const at = Number(out.readBigUInt64LE(8)) as import("bun:ffi").Pointer;
  try {
    const copy = Buffer.alloc(size);
    if (size) copy.set(new Uint8Array(toArrayBuffer(at, 0, size)));
    return copy;
  } finally {
    l.LocalFree(at);
  }
}
