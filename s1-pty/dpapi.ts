// Part 2: DPAPI round trip via bun:ffi. Run: bun dpapi.ts
import { dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from 'bun:ffi';

const sig = { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 } as const;
const crypt32 = dlopen('crypt32.dll', { CryptProtectData: sig, CryptUnprotectData: sig });
const kernel32 = dlopen('kernel32.dll', { LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr } });

function blobOf(data: Uint8Array): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(data.length, 0);
  b.writeBigUInt64LE(BigInt(ptr(data)), 8);
  return b;
}

function dpapi(protect: boolean, data: Uint8Array, entropy: Uint8Array): Buffer | null {
  const inBlob = blobOf(data);
  const eBlob = blobOf(entropy);
  const out = Buffer.alloc(16);
  const fn = protect ? crypt32.symbols.CryptProtectData : crypt32.symbols.CryptUnprotectData;
  const ok = fn(inBlob, null, eBlob, null, null, 0x1, out);
  void [data, entropy];
  if (!ok) return null;
  const size = out.readUInt32LE(0);
  const at = Number(out.readBigUInt64LE(8)) as Pointer;
  try {
    return Buffer.from(new Uint8Array(toArrayBuffer(at, 0, size)));
  } finally {
    kernel32.symbols.LocalFree(at);
  }
}

export function runDpapi() {
  const entropy = Buffer.from('kedalion');
  const plain = Buffer.from('s1-secret-' + crypto.randomUUID(), 'utf8');
  const sealed = dpapi(true, plain, entropy);
  if (!sealed) return { pass: false, error: 'CryptProtectData failed' };
  const back = dpapi(false, sealed, entropy);
  const wrongEntropy = dpapi(false, sealed, Buffer.from('other'));
  return {
    pass: !!back && back.equals(plain) && wrongEntropy === null && !sealed.includes(plain),
    sealedBytes: sealed.length,
    roundTripEqual: !!back && back.equals(plain),
    wrongEntropyRejected: wrongEntropy === null,
    plaintextNotInSealed: !sealed.includes(plain),
  };
}

if (import.meta.main) console.log(JSON.stringify(runDpapi(), null, 1));
