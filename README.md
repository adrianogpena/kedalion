# Kedalion

A local-first desktop workspace: one window with a Dashboard, an Agents view for Claude Code sessions, an Explorer (files, editor, terminal, Git) and a Browser. It runs from source with [Bun](https://bun.sh); nothing is compiled or published to npm.

Windows first. macOS is built to the same interfaces and checked in CI, but only Windows is verified by hand.

## Views

| View | What it is |
|---|---|
| Dashboard | Arrangeable panels: GitHub, Jira, tickets, calendar, feeds, timesheet, ops. Connections are set in Settings. |
| Agents | Claude Code sessions: tree, transcript, activity, trajectory, usage and budgets, skills, accounts. |
| Explorer | Project tree, tabbed editors (code and rich Markdown), viewers, diff and compare, a terminal, SQL and curl panels. |
| Browser | A Chromium window driven over CDP, with DevTools, favorites and an MCP tool set for agents. |
| Settings | One shell for every group, with search, instant save and a Data section (SQL connections, REST environments, MCP status). |

The app also serves two MCP servers to the Claude sessions it launches: `kedalion-data` (SQL, REST, Kubernetes read-only) and `kedalion-browser`. `~/.kedalion/mcp.json` holds their URLs with placeholders for the token and session id, never a secret.

## Requirements

- Windows 10/11 with WebView2 (macOS: WKWebView).
- [Bun](https://bun.sh) at the version in `.bun-version`.
- Edge or Chrome for the Browser view.
- Optional: `git`, `claude`, `gh`, `kubectl`. `bun run doctor` reports what is found.

## Run

```
bun install
bun start
```

`bun start` builds the web bundle, then starts the server and the window detached. A second `bun start` hands off to the running app. Closing the main window quits everything; there is no tray or autostart.

To update: `git pull`, `bun install`, `bun start`.

Optional: `bun run install-app` adds Start menu and Desktop shortcuts, the `kedalion://` handler and the toast registration; `bun run uninstall-app` reverses it.

## Data

Everything lives in `~/.kedalion` (override with `KEDALION_HOME`): `kedalion.db`, `config.json`, the vault for secrets, logs and `browser-profile`. The default port is 27610 (`KEDALION_PORT` or `--port` overrides it). Secrets are never logged.

To bring data over from the 1.x app, see [docs/CUTOVER.md](docs/CUTOVER.md).

## More

- [CONTRIBUTING.md](CONTRIBUTING.md): commands, layout, adding a view or module, Nocturne sync, releases.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the server, modules and views fit together.
- [docs/NOCTURNE.md](docs/NOCTURNE.md): the design system package and how it is synced.
- [docs/CUTOVER.md](docs/CUTOVER.md): import from 1.x, registrations, rollback.

MIT licence, see [LICENSE.md](LICENSE.md).
