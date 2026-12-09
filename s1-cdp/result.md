# S1 CDP pipe and port mode

Edge: C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe; Bun 1.4.5. Channel: node:child_process with stdio fds 3/4 (Bun.spawn: does not work, see below).

| Criterion | Result | Numbers |
|---|---|---|
| Pipe survives Job Object (KILL_ON_JOB_CLOSE) | PASS | Edge alive while harness alive: true; alive 3 s after harness killed: false |
| 1,000 round trips | PASS | n=1000 wrong=0 p50=0.15 ms p95=1.22 ms max=68.46 ms |
| Iframe target attach | PASS | via auto (127.0.0.1:54531 -> localhost:54530) |
| Tracing 60.12 s record and stop | PASS | 2671 chunks, 76688087 chars, end to complete 7734 ms |
| DevTools frontend assets | PASS | inspector folder: false; served by port-mode Edge /devtools/: true; relayed msgs: {"toBrowser":65,"toFrontend":36} |
| Port mode refuses foreign Origin | PASS | foreign: refused; no Origin: accepted: {"id":1,"result":{"protocolVersion":"1.3","product":"Edg/158 |

## Bun.spawn
Bun.spawn extra stdio gives only numeric ids that are not usable fds; node:child_process is the channel. Probe: `{"bun":"1.4.5","spawned":true,"stdioKeys":["0","1","2","3","4"],"stdioTypes":["null","null","null","Number","Number"],"fds":[488,476],"write":"EBADF: bad file descriptor, write","answer":"readerr EBADF: bad file descriptor, read"}`

## Frontend
no resources/inspector folder: frontend is packed in msedge.dll/pak; assets are obtained only through a port-mode Edge /devtools/ route (or the DevTools frontend of a spawned port-mode helper). Viewer probe: `{"title":"DevTools - data:text/html,<title>debugged</title><h1>hello</h1>","panes":2,"body":"DevTools is undocked","shadow":true}`

## Flip for g20
None: all three channel criteria pass with the pipe through node:child_process.
Raw: result.json, out/*.json. Re-run one step: `bun run.ts <step>` then `bun run.ts report`.
