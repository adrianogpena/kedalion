# S1 window spike result (2026-12-09, Bun 1.4.5, webview-bun 2.4.0)

Harness: `main.ts <mode>` (main thread: `Bun.serve` on 127.0.0.1 with a `/ws` heartbeat page, console ctrl handler, driver), `worker.ts` (Worker: webview-bun window, window-proc subclass, ProcessFailed handler, `run()`), `run-all.ts` (runs every phase, writes `result.json`), `toast/toast.ts`, `run-logoff.cmd`.

| Criterion | Result |
| --- | --- |
| Native window handle | `webview.unsafeWindowHandle` works on the Worker (no `FindWindowW` needed) |
| Subclass on the Worker | `SetWindowLongPtrW(GWLP_WNDPROC)` + `JSCallback` + `CallWindowProcW`: works, called on the Worker thread |
| Simulated `WM_QUERYENDSESSION` (`SendMessageTimeoutW`, lParam `ENDSESSION_LOGOFF`) | arrives on the Worker (`thread: worker`), returns TRUE; `WM_ENDSESSION` wParam 0 (cancelled) also arrives; window survives |
| User close (`PostMessageW(WM_CLOSE)`) | logs `WM_CLOSE` only, `run()` returns, ws closes with 1001 |
| WebView2 `ProcessFailed` | subscribed through the vtable (controller slot 25 `get_CoreWebView2`, `add_ProcessFailed` slot 25); fired after `taskkill /F /T` of the harness' `msedgewebview2.exe` child: kind 0 (`BROWSER_PROCESS_EXITED`) |
| After the kill | `IsWindow` still 1, `run()` does not return, the page's WebSocket closes at once (code 1006), so the app must close the window itself (R6 reading: the event is detected, no flip) |
| Toast from a shortcut with AUMID | `Show()` succeeded (`setting=Enabled`) for `Kedalion.Spike` with a scratch shortcut; shortcut and registry key removed afterwards. `Get-StartApps` lagged (empty right after install, 1 right after removal, 0 later), so the shown toast itself was not seen by the agent: user check |
| Real logoff | pending (user runs `run-logoff.cmd`) |

## Real logoff test
Run `run-logoff.cmd` (starts `bun main.ts logoff` in its own minimized console), log off, sign in, read `events.jsonl`.

`events.jsonl` line: `{"t":ISO,"ms":epoch,"run":"<mode>-<pid>","pid":n,"thread":"main|worker|console","event":"...", ...data}`. Events: `start` (processStartIso, osBootIso, tickCount64), `ctrl-handler`, `window`, `subclass`, `processfailed-subscribe`, `WM_CLOSE`/`WM_QUERYENDSESSION`/`WM_ENDSESSION` (wParam, lParam hex, logoffFlag; real logoff: wParam 0x1), `CTRL_LOGOFF_EVENT`/`CTRL_SHUTDOWN_EVENT` (thread console), `ws-open`/`ws-close`, `ProcessFailed` (kind), `run-returned`, `phase-done`.
