// bun run-all.ts: runs the phases endsession, close, crash, toast in separate processes; writes result.json and result.md.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dir, eventsFile } from './log.ts';

rmSync(eventsFile, { force: true });
const phases: Record<string, any> = {};
for (const [name, args] of [['endsession', ['main.ts', 'endsession']], ['close', ['main.ts', 'close']], ['crash', ['main.ts', 'crash']], ['toast', ['toast/toast.ts']]] as const) {
  rmSync(join(dir, `phase-${name}.json`), { force: true });
  const r = Bun.spawnSync([process.execPath, ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 90_000 });
  try {
    phases[name] = JSON.parse(readFileSync(join(dir, `phase-${name}.json`), 'utf8'));
  } catch {
    phases[name] = { error: `no phase file, exit ${r.exitCode}`, stderr: r.stderr.toString().slice(0, 500) };
  }
}
const events = readFileSync(eventsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const of = (mode: string, ev: string) => events.filter((e) => e.run.startsWith(`${mode}-`) && e.event === ev);
const result = {
  date: new Date().toISOString(),
  bun: Bun.version,
  webviewBun: '2.4.0',
  windowHandle: { viaUnsafeWindowHandle: of('endsession', 'window')[0]?.unsafeWindowHandle === true },
  endSession: {
    simulatedOnWorker: of('endsession', 'WM_QUERYENDSESSION').length === 1 && of('endsession', 'WM_ENDSESSION').length === 1,
    arrivedOnThread: of('endsession', 'WM_QUERYENDSESSION')[0]?.thread,
    queryEndSession: phases.endsession.queryEndSession,
    endSessionCancelled: phases.endsession.endSessionCancelled,
    windowSurvivedSimulation: phases.endsession.isWindowAfter === 1,
    realLogoff: 'pending: user runs run-logoff.cmd (g8 instructions)',
  },
  userClose: {
    logged: events.filter((e) => e.run.startsWith('close-') && ['WM_CLOSE', 'WM_QUERYENDSESSION', 'WM_ENDSESSION'].includes(e.event)).map((e) => e.event),
    onlyWmClose: events.filter((e) => e.run.startsWith('close-') && ['WM_QUERYENDSESSION', 'WM_ENDSESSION'].includes(e.event)).length === 0 && of('close', 'WM_CLOSE').length === 1,
    runReturned: phases.close.closedAfter,
  },
  webview2Crash: {
    processFailedFired: of('crash', 'ProcessFailed').length > 0,
    kinds: of('crash', 'ProcessFailed').map((e) => e.kind),
    subscribed: of('crash', 'processfailed-subscribe')[0]?.ok,
    isWindowAfterKill: phases.crash.isWindowAfter,
    runReturnedAfterKill: phases.crash.runReturnedAfter1s,
    wsClosedAfterKill: phases.crash.wsClosedAfterKill,
  },
  toast: phases.toast,
  phases,
};
writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
console.log(JSON.stringify({ endSession: result.endSession, userClose: result.userClose, webview2Crash: result.webview2Crash, toastRemoved: result.toast.removed }, null, 1));
