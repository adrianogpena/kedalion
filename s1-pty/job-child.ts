// Harness child for the Job Object test. Run: bun job-child.ts <job|nojob> <pidfile>
// With "job": creates a job with KILL_ON_JOB_CLOSE, assigns itself, then spawns cmd -> ping -t.
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { writeFileSync } from 'node:fs';

const [mode, pidfile] = process.argv.slice(2);

if (mode === 'job') {
  const k = dlopen('kernel32.dll', {
    CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    GetCurrentProcess: { args: [], returns: FFIType.ptr },
    GetLastError: { args: [], returns: FFIType.u32 },
  });
  const job = k.symbols.CreateJobObjectW(null, null);
  if (!job) throw new Error('CreateJobObjectW ' + k.symbols.GetLastError());
  const info = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64)
  info.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if (!k.symbols.SetInformationJobObject(job, 9, info, 144)) throw new Error('SetInformationJobObject ' + k.symbols.GetLastError());
  if (!k.symbols.AssignProcessToJobObject(job, k.symbols.GetCurrentProcess())) throw new Error('AssignProcessToJobObject ' + k.symbols.GetLastError());
  void ptr;
}

const child = Bun.spawn(['cmd.exe', '/c', 'ping -t 127.0.0.1 > nul'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
writeFileSync(pidfile, JSON.stringify({ harness: process.pid, cmd: child.pid }));
setInterval(() => {}, 1000);
