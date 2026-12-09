// Windows process queries through bun:ffi: creation time, snapshot of pids, command lines.
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TH32CS_SNAPPROCESS = 2;
const ProcessCommandLineInformation = 60;
const INVALID_HANDLE = 0xffffffffffffffffn;

type Ffi = typeof import("bun:ffi");

interface Libs {
  ffi: Ffi;
  k: ReturnType<typeof openKernel>;
  nt: ReturnType<typeof openNt>;
}

function openKernel(ffi: Ffi) {
  const { dlopen, FFIType: T } = ffi;
  return dlopen("kernel32.dll", {
    OpenProcess: { args: [T.u32, T.i32, T.u32], returns: T.u64 },
    GetProcessTimes: { args: [T.u64, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.i32 },
    CloseHandle: { args: [T.u64], returns: T.i32 },
    CreateToolhelp32Snapshot: { args: [T.u32, T.u32], returns: T.u64 },
    Process32FirstW: { args: [T.u64, T.ptr], returns: T.i32 },
    Process32NextW: { args: [T.u64, T.ptr], returns: T.i32 },
  });
}

function openNt(ffi: Ffi) {
  const { dlopen, FFIType: T } = ffi;
  return dlopen("ntdll.dll", {
    NtQueryInformationProcess: { args: [T.u64, T.u32, T.ptr, T.u32, T.ptr], returns: T.i32 },
  });
}

let libs: Libs | null | undefined;

function load(): Libs | null {
  if (libs !== undefined) return libs;
  try {
    const ffi = require("bun:ffi") as Ffi;
    libs = { ffi, k: openKernel(ffi), nt: openNt(ffi) };
  } catch {
    libs = null;
  }
  return libs;
}

/** Creation time of a process as a FILETIME string (100 ns ticks since 1601); undefined when unreadable. */
export function windowsProcessStartTime(pid: number): string | undefined {
  const l = load();
  if (!l) return undefined;
  const { ptr } = l.ffi;
  const h = l.k.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!h) return undefined;
  try {
    const t = new BigUint64Array(4);
    const ok = l.k.symbols.GetProcessTimes(h, ptr(t), ptr(t, 8), ptr(t, 16), ptr(t, 24));
    return ok ? t[0]!.toString() : undefined;
  } finally {
    l.k.symbols.CloseHandle(h);
  }
}

/** All pids from a toolhelp snapshot. */
export function windowsPids(): number[] {
  const l = load();
  if (!l) return [];
  const { ptr } = l.ffi;
  const snap = l.k.symbols.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (!snap || snap === INVALID_HANDLE) return [];
  const pids: number[] = [];
  try {
    // PROCESSENTRY32W (x64): dwSize@0, th32ProcessID@8, size 568.
    const entry = Buffer.alloc(568);
    entry.writeUInt32LE(568, 0);
    let ok = l.k.symbols.Process32FirstW(snap, ptr(entry));
    while (ok) {
      pids.push(entry.readUInt32LE(8));
      ok = l.k.symbols.Process32NextW(snap, ptr(entry));
    }
  } finally {
    l.k.symbols.CloseHandle(snap);
  }
  return pids;
}

/** Command line of a process (NtQueryInformationProcess class 60); undefined when it cannot be read. */
export function windowsCommandLine(pid: number): string | undefined {
  const l = load();
  if (!l) return undefined;
  const { ptr } = l.ffi;
  const h = l.k.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!h) return undefined;
  try {
    let size = 1024;
    for (let attempt = 0; attempt < 3; attempt++) {
      const buf = Buffer.alloc(size);
      const need = new Uint32Array(1);
      const status = l.nt.symbols.NtQueryInformationProcess(h, ProcessCommandLineInformation, ptr(buf), size, ptr(need));
      if (status >= 0) {
        // UNICODE_STRING (x64): Length u16@0, MaximumLength u16@2, Buffer ptr@8 pointing into buf.
        const length = buf.readUInt16LE(0);
        return buf.subarray(16, 16 + length).toString("utf16le");
      }
      // STATUS_INFO_LENGTH_MISMATCH, STATUS_BUFFER_OVERFLOW, STATUS_BUFFER_TOO_SMALL
      if (![0xc0000004, 0x80000005, 0xc0000023].includes(status >>> 0)) return undefined;
      size = Math.max(need[0]!, size * 2);
    }
    return undefined;
  } finally {
    l.k.symbols.CloseHandle(h);
  }
}
