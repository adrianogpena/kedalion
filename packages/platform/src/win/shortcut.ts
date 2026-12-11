// .lnk files with an AppUserModelId: COM IShellLinkW + IPropertyStore + IPersistFile through bun:ffi.

export interface ShortcutSpec {
  /** Absolute path of the `.lnk` to write. */
  path: string;
  target: string;
  args?: string;
  workingDir?: string;
  description?: string;
  /** `.ico` or `.exe` shown as the icon; index 0. */
  icon?: string;
  appUserModelId?: string;
}

/** GUID in its in-memory layout (the first three groups little-endian). */
export function guidBytes(guid: string): Buffer {
  const hex = guid.replace(/[{}-]/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error(`bad guid: ${guid}`);
  const b = Buffer.alloc(16);
  b.writeUInt32LE(parseInt(hex.slice(0, 8), 16), 0);
  b.writeUInt16LE(parseInt(hex.slice(8, 12), 16), 4);
  b.writeUInt16LE(parseInt(hex.slice(12, 16), 16), 6);
  Buffer.from(hex.slice(16), "hex").copy(b, 8);
  return b;
}

/** NUL-terminated UTF-16LE. */
export function wide(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf16le");
}

const CLSID_ShellLink = "00021401-0000-0000-C000-000000000046";
const IID_IShellLinkW = "000214F9-0000-0000-C000-000000000046";
const IID_IPropertyStore = "886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99";
const IID_IPersistFile = "0000010B-0000-0000-C000-000000000046";
// PKEY_AppUserModel_ID
const FMTID_AppUserModel = "9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3";
const PID_AppUserModel_ID = 5;
const VT_LPWSTR = 31;

/** PROPERTYKEY (fmtid + pid) for the AppUserModelId. */
export function appUserModelKey(): Buffer {
  const b = Buffer.alloc(20);
  guidBytes(FMTID_AppUserModel).copy(b, 0);
  b.writeUInt32LE(PID_AppUserModel_ID, 16);
  return b;
}

/** PROPVARIANT (24 bytes on x64) of type VT_LPWSTR pointing at `text`; keep `text` alive while it is used. */
export function propVariantString(textAddress: number | bigint): Buffer {
  const b = Buffer.alloc(24);
  b.writeUInt16LE(VT_LPWSTR, 0);
  b.writeBigUInt64LE(BigInt(textAddress), 8);
  return b;
}

/** Writes the shortcut; throws on any failed COM call. Windows only. */
export function createShortcut(spec: ShortcutSpec): void {
  if (process.platform !== "win32") throw new Error("shortcuts are only written on Windows");
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, ptr, read, CFunction } = ffi;
  type Ptr = import("bun:ffi").Pointer;

  const ole32 = dlopen("ole32.dll", {
    CoInitializeEx: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    CoCreateInstance: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  // COINIT_APARTMENTTHREADED; S_FALSE and RPC_E_CHANGED_MODE both leave COM usable.
  ole32.symbols.CoInitializeEx(null, 2);

  const method = (obj: Ptr, index: number, args: import("bun:ffi").FFITypeOrString[]) => {
    const vtbl = read.ptr(obj, 0) as unknown as Ptr;
    const fn = read.ptr(vtbl, index * 8) as unknown as Ptr;
    return CFunction({ ptr: fn, args, returns: FFIType.i32 }) as unknown as (...a: unknown[]) => number;
  };
  const check = (hr: number, what: string) => {
    if (hr < 0) throw new Error(`${what} failed: 0x${(hr >>> 0).toString(16)}`);
  };
  const release = (obj: Ptr) => method(obj, 2, [FFIType.ptr])(obj);
  const query = (obj: Ptr, iid: string, what: string): Ptr => {
    const out = Buffer.alloc(8);
    check(method(obj, 0, [FFIType.ptr, FFIType.ptr, FFIType.ptr])(obj, ptr(guidBytes(iid)), ptr(out)), what);
    return Number(out.readBigUInt64LE(0)) as unknown as Ptr;
  };

  const out = Buffer.alloc(8);
  check(
    ole32.symbols.CoCreateInstance(ptr(guidBytes(CLSID_ShellLink)), null, 1, ptr(guidBytes(IID_IShellLinkW)), ptr(out)),
    "CoCreateInstance(ShellLink)",
  );
  const link = Number(out.readBigUInt64LE(0)) as unknown as Ptr;
  const keep: Buffer[] = [];
  const str = (s: string) => {
    const b = wide(s);
    keep.push(b);
    return ptr(b);
  };
  try {
    const setStr = (index: number, value: string | undefined, what: string) => {
      if (value) check(method(link, index, [FFIType.ptr, FFIType.ptr])(link, str(value)), what);
    };
    setStr(20, spec.target, "SetPath");
    setStr(11, spec.args, "SetArguments");
    setStr(9, spec.workingDir, "SetWorkingDirectory");
    setStr(7, spec.description, "SetDescription");
    if (spec.icon) check(method(link, 17, [FFIType.ptr, FFIType.ptr, FFIType.i32])(link, str(spec.icon), 0), "SetIconLocation");

    if (spec.appUserModelId) {
      const store = query(link, IID_IPropertyStore, "QueryInterface(IPropertyStore)");
      try {
        const id = wide(spec.appUserModelId);
        const variant = propVariantString(ptr(id) as unknown as number);
        check(method(store, 6, [FFIType.ptr, FFIType.ptr, FFIType.ptr])(store, ptr(appUserModelKey()), ptr(variant)), "SetValue");
        check(method(store, 7, [FFIType.ptr])(store), "Commit");
        keep.push(id, variant);
      } finally {
        release(store);
      }
    }

    const file = query(link, IID_IPersistFile, "QueryInterface(IPersistFile)");
    try {
      check(method(file, 6, [FFIType.ptr, FFIType.ptr, FFIType.i32])(file, str(spec.path), 1), "Save");
    } finally {
      release(file);
    }
  } finally {
    release(link);
  }
  void keep;
}
