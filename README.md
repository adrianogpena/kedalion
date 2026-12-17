# Kedalion

A local-first desktop workspace: one window with a Dashboard, an Agents view for Claude Code sessions, an Explorer (files, editor, terminal, Git) and a Browser. It runs from source with [Bun](https://bun.sh); nothing is compiled or published to npm.

Windows first. macOS is built to the same interfaces and checked in CI, but only Windows is verified by hand.

## Views

| View | What it is |
|---|---|
| Dashboard | Arrangeable panels: GitHub, Jira, tickets, calendar, feeds, timesheet, ops. Connections are set in Settings. |
| Agents | Claude Code sessions: tree, transcript, trajectory, usage and budgets, skills, accounts. |
| Explorer | Project tree, tabbed editors (code and rich Markdown), viewers, diff and compare, a terminal, SQL and curl panels. |
| Browser | A Chromium window driven over CDP, with DevTools, favorites and an MCP tool set for agents. |
| Settings | One shell for every group, with search, instant save and a Data section (SQL connections, REST environments, MCP status). |

The app also serves two MCP servers to the Claude sessions it launches: `kedalion-data` (SQL, REST, Kubernetes read-only) and `kedalion-browser`. `~/.kedalion/mcp.json` holds their URLs with placeholders for the token and session id, never a secret.

## Screenshots

All images use invented demo data.

### Dashboard

Panels you arrange yourself, here a clock, countdowns, notes, links, URL health checks and an exchange rate. Layouts are tabs, and each panel has its own settings.

![Dashboard](docs/dashboard.png)

### Agents

Claude Code sessions grouped by project on the left, the selected session's transcript on the right, with tool calls and diffs inline. The card at the bottom left shows today's cost and how full the context is.

![Agents](docs/agents.png)

### Trajectory

Every step of one session in order (prompts, model replies, file edits, shell commands), with tokens, duration and context size for the selected step. Keys `j` and `k` move between steps, `e` jumps to the next error.

![Trajectory](docs/trajectory.png)

### Usage

What your sessions cost: totals for today, the week and the month with token counts, a 30-day chart, the hourly burn rate and a per-session breakdown.

![Usage](docs/usage.png)

### Explorer

The project tree with Git status marks on the left and tabbed editors on the right, here a Markdown file in rich view (switch to Source for the text).

![Explorer](docs/explorer.png)

### Settings

One place for every group, with search and instant save. Shown: the Appearance page, where you pick the Nocturne theme (Ink, Dusk, Slate or Paper), density and zoom.

![Settings](docs/settings.png)

## Requirements

- Windows 10/11 with WebView2 (macOS: WKWebView). Start menu shortcuts (`install-app`) are Windows only for now.
- [Bun](https://bun.sh) at the version in `.bun-version`.
- Edge or Chrome for the Browser view.
- Optional: `git`, `claude`, `gh`, `kubectl`. `bun run doctor` reports what is found.

## Run

```
bun install
bun start
```

`bun start` builds the web bundle, then starts the server and the window detached. A second `bun start` hands off to the running app. Closing the main window quits everything; there is no tray or autostart.

To update: `git pull`, `bun install`, `bun start`. `bun run dev:window` runs a separate copy against `~/.kedalion-dev` (port 27611), leaving your real data alone.

### Start menu and pinning

`bun run install-app` (Windows) puts a **Kedalion** shortcut in the Start menu and on the Desktop, so you can start the app without a terminal. It also registers the `kedalion://` link handler and the notification (toast) identity, and uses the Kedalion icon.

- Find **Kedalion** in the Start menu (search or *All apps*) and right-click it: **Pin to Start** or **More > Pin to taskbar**. The pinned icon and notifications keep the Kedalion name and icon.
- The shortcut launches this checkout (`packages/build/src/start.ts`), so keep the folder where it is, or run `bun run install-app` again after moving it. `git pull` and `bun install` update the app; the shortcut stays valid.
- `bun run uninstall-app` removes the shortcuts and restores the registry values it changed (they are recorded in `~/.kedalion/install-manifest.json`).
- With a custom `KEDALION_HOME`, add `--register` to `install-app`.

## Data

Everything lives in `~/.kedalion` (override with `KEDALION_HOME`): `kedalion.db`, `config.json`, the vault for secrets, logs and `browser-profile`. The default port is 27610 (`KEDALION_PORT` or `--port` overrides it). Secrets are never logged.

To bring data over from the 1.x app, see [docs/CUTOVER.md](docs/CUTOVER.md).

## More

- [CONTRIBUTING.md](CONTRIBUTING.md): commands, layout, adding a view or module, Nocturne sync, releases.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the server, modules and views fit together.
- [docs/NOCTURNE.md](docs/NOCTURNE.md): the design system package and how it is synced.
- [docs/CUTOVER.md](docs/CUTOVER.md): import from 1.x, registrations, rollback.

MIT licence, see [LICENSE.md](LICENSE.md).
