// Copy of s3/win.ts writeShortcut only (S3 is read-only for this spike).
import { CFunction, dlopen, FFIType, type Pointer, ptr, read } from 'bun:ffi';
const { i32, u32, pointer } = FFIType;
const ole = dlopen('ole32.dll', {
  CoInitializeEx: { args: [pointer, u32], returns: i32 },
  CoCreateInstance: { args: [pointer, pointer, u32, pointer, pointer], returns: i32 },
}).symbols;

const w = (s: string) => Buffer.from(`${s}\0`, 'utf16le');
const guid = (s: string) => {
  const [a, b, c, d, e] = s.split('-') as [string, string, string, string, string];
  const g = Buffer.alloc(16);
  g.writeUInt32LE(parseInt(a, 16), 0);
  g.writeUInt16LE(parseInt(b, 16), 4);
  g.writeUInt16LE(parseInt(c, 16), 6);
  Buffer.from(d + e, 'hex').copy(g, 8);
  return g;
};
const ok = (hr: number, what: string) => {
  if (hr < 0) throw new Error(`${what}: 0x${(hr >>> 0).toString(16)}`);
};
const call = (obj: Pointer, slot: number, types: FFIType[], ...args: any[]): number => {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, slot * 8) as Pointer;
  return (CFunction({ ptr: fn, args: [pointer, ...types], returns: i32 }) as any)(obj, ...args);
};
const query = (obj: Pointer, iid: string): Pointer => {
  const out = Buffer.alloc(8);
  ok(call(obj, 0, [pointer, pointer], ptr(guid(iid)), ptr(out)), `QueryInterface ${iid}`);
  return Number(out.readBigUInt64LE()) as Pointer;
};

export function writeShortcut(file: string, o: { target: string; args: string; icon: string; aumid: string; cwd: string }) {
  ole.CoInitializeEx(null, 2);
  const out = Buffer.alloc(8);
  ok(ole.CoCreateInstance(ptr(guid('00021401-0000-0000-C000-000000000046')), null, 1, ptr(guid('000214F9-0000-0000-C000-000000000046')), ptr(out)), 'CoCreateInstance');
  const link = Number(out.readBigUInt64LE()) as Pointer;
  ok(call(link, 20, [pointer], ptr(w(o.target))), 'SetPath');
  ok(call(link, 11, [pointer], ptr(w(o.args))), 'SetArguments');
  ok(call(link, 9, [pointer], ptr(w(o.cwd))), 'SetWorkingDirectory');
  ok(call(link, 17, [pointer, i32], ptr(w(o.icon)), 0), 'SetIconLocation');
  const store = query(link, '886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99');
  const key = Buffer.alloc(20);
  guid('9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3').copy(key);
  key.writeUInt32LE(5, 16);
  const text = w(o.aumid), value = Buffer.alloc(24);
  value.writeUInt16LE(31, 0); // VT_LPWSTR
  value.writeBigUInt64LE(BigInt(ptr(text)), 8);
  ok(call(store, 6, [pointer, pointer], ptr(key), ptr(value)), 'SetValue');
  ok(call(store, 7, []), 'Commit');
  const persist = query(link, '0000010b-0000-0000-C000-000000000046');
  ok(call(persist, 6, [pointer, i32], ptr(w(file)), 1), 'Save');
  for (const p of [persist, store, link]) call(p, 2, []);
}
