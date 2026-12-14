// A Job Object with KILL_ON_JOB_CLOSE: the app process joins it, children inherit it and die with the app.
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const JobObjectExtendedLimitInformation = 9;

// Kept for the life of the process: closing the handle is what kills the children.
let job: unknown = null;

/** Creates the job and assigns the current process to it. Throws with the Win32 error on failure. */
export function joinKillOnCloseJob(): void {
  if (job) return;
  const { dlopen, FFIType: T } = require("bun:ffi") as typeof import("bun:ffi");
  const k = dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [T.ptr, T.ptr], returns: T.ptr },
    SetInformationJobObject: { args: [T.ptr, T.i32, T.ptr, T.u32], returns: T.i32 },
    AssignProcessToJobObject: { args: [T.ptr, T.ptr], returns: T.i32 },
    GetCurrentProcess: { args: [], returns: T.ptr },
    GetLastError: { args: [], returns: T.u32 },
  });
  const handle = k.symbols.CreateJobObjectW(null, null);
  if (!handle) throw new Error(`CreateJobObjectW failed: ${k.symbols.GetLastError()}`);
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64): 144 bytes, LimitFlags at offset 16.
  const info = Buffer.alloc(144);
  info.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16);
  if (!k.symbols.SetInformationJobObject(handle, JobObjectExtendedLimitInformation, info, 144)) {
    throw new Error(`SetInformationJobObject failed: ${k.symbols.GetLastError()}`);
  }
  if (!k.symbols.AssignProcessToJobObject(handle, k.symbols.GetCurrentProcess())) {
    throw new Error(`AssignProcessToJobObject failed: ${k.symbols.GetLastError()}`);
  }
  job = handle;
}

/** Drops the kill-on-close limit, so a process started now survives this one. */
export function releaseKillOnCloseJob(): void {
  if (!job) return;
  const { dlopen, FFIType: T } = require("bun:ffi") as typeof import("bun:ffi");
  const k = dlopen("kernel32.dll", { SetInformationJobObject: { args: [T.ptr, T.i32, T.ptr, T.u32], returns: T.i32 } });
  k.symbols.SetInformationJobObject(job as never, JobObjectExtendedLimitInformation, Buffer.alloc(144), 144);
}
