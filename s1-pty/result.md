# S1 pty / FFI / oracledb
Bun 1.4.5, 2026-12-09T16:19:46.513Z

| criterion | result |
| --- | --- |
| 10 ConPTY sessions: exit code, resize, echo | PASS |
| claude interactive session: 2 resizes, kill | PASS |
| DPAPI round trip (bun:ffi) | PASS |
| Job Object kills the tree; control leaves it | PASS |
| oracledb thin connect | PASS  |

## pty sessions
| # | exit (expected) | size (expected) | echo | ms |
| --- | --- | --- | --- | --- |
| 0 | 0 (0) | 100x30 (100x30) | true | 245 |
| 1 | 1 (1) | 101x31 (101x31) | true | 243 |
| 2 | 2 (2) | 102x32 (102x32) | true | 246 |
| 3 | 3 (3) | 103x33 (103x33) | true | 247 |
| 4 | 4 (4) | 104x34 (104x34) | true | 245 |
| 5 | 5 (5) | 105x35 (105x35) | true | 248 |
| 6 | 6 (6) | 106x36 (106x36) | true | 243 |
| 7 | 7 (7) | 107x37 (107x37) | true | 244 |
| 8 | 8 (8) | 108x38 (108x38) | true | 258 |
| 9 | 9 (9) | 109x39 (109x39) | true | 244 |

claude: {"ran":true,"path":"C:\\Users\\dipe\\AppData\\Roaming\\npm\\claude.cmd","aliveAfterResizes":true,"outputBeforeResize":1368,"outputTotal":6017,"killedExit":1,"killMs":306,"killOk":true}

## Not measured
- No 24 h run (g8 composes these parts into the soak); no pty throughput; claude session was not driven past start-up.
