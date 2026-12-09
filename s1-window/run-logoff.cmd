@echo off
rem Starts the S1 logoff harness in its own console window (minimized) and returns. Then log off (not shut down) and sign back in;
rem read events.jsonl in this folder: lines with "run":"logoff-<pid>" ("WM_QUERYENDSESSION", "WM_ENDSESSION" wParam 0x1, "CTRL_LOGOFF_EVENT").
cd /d "%~dp0"
start "S1 logoff harness" /MIN bun main.ts logoff
echo Harness started. Log off now, sign in again, then read %~dp0events.jsonl
