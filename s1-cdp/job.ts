// Job Object with KILL_ON_JOB_CLOSE; the current process joins it, so Edge started afterwards inherits it.
import { dlopen, FFIType, ptr } from 'bun:ffi';

const k32 = dlopen('kernel32.dll', {
  CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  GetCurrentProcess: { args: [], returns: FFIType.ptr },
  GetLastError: { args: [], returns: FFIType.u32 },
});

export function joinKillOnCloseJob() {
  const job = k32.symbols.CreateJobObjectW(null, null);
  if (!job) throw new Error(`CreateJobObjectW failed ${k32.symbols.GetLastError()}`);
  const info = new Uint8Array(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64
  new DataView(info.buffer).setUint32(16, 0x2000, true); // LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if (!k32.symbols.SetInformationJobObject(job, 9, ptr(info), info.length)) throw new Error(`SetInformationJobObject failed ${k32.symbols.GetLastError()}`);
  if (!k32.symbols.AssignProcessToJobObject(job, k32.symbols.GetCurrentProcess())) throw new Error(`AssignProcessToJobObject failed ${k32.symbols.GetLastError()}`);
  return job;
}
