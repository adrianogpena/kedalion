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

## MCP tools for sessions

Both servers listen on the app's port with a per-start token. A session launched from the Agents view receives the token and its session id through the environment, so its Claude Code finds the tools without setup. Sessions started outside the app have no token and no tools. The app must be running.

### kedalion-data

Works on the connections saved in Settings > Data. Output is compact text and capped; narrow it with the options below instead of asking for everything.

| Tool | Use |
|---|---|
| `data_sources` | Lists SQL connections, REST environments and Kubernetes contexts (`kind` lists one). Run it first. |
| `sql_schema`, `sql_table` | Find tables by name, then read indexes, constraints and DDL. |
| `sql_run` | Read-only `SELECT` and `WITH`, one statement, no trailing semicolon. Rows come back as a tab-separated table; `maxRows`, `maxCell` and fewer columns shorten it. |
| `sql_explain` | Shows the plan without running the statement. |
| `sql_write` | The only way to change data. Pass `expectRows` when the row count is known, and roll back test changes. |
| `rest_send` | Sends an HTTP request from the Kedalion server. `{{name}}` is filled from the chosen environment, so secrets are used but never shown. `select` (JSON path), `grep`, `offset`/`limit` and `saveTo` trim long bodies; `rest_body` re-reads one by its id. |
| `kube_get`, `kube_logs`, `kube_secret` | Read-only: list or read objects, tail pod logs, read a Secret's decoded keys for test credentials. |
| `data_recent` | Lists the SQL and HTTP calls this session already made, to recover state after a context compaction. |

Rules a session keeps: it never picks a connection, environment, context or namespace the user did not name; it never prints secret values; `sql_run` cannot write.

Reading results: a SQL result is a header row plus tab-separated rows, with a note when it was cut at the row cap. A REST result shows status, timing, headers and body, and ends with `ASSERT PASS` or `ASSERT FAIL` when the call carried `expectStatus`, `expectBody` or `expectJson`; a failed assertion is an error, so a session can use `rest_send` as a test.

Typical uses: check what a feature wrote to the database, compare data before and after a change, explain a slow query, run an API smoke test with assertions, and read pod logs for the failing request.

### kedalion-browser

Drives the Chromium of the Browser view, with its own persistent profile, so logins and cookies survive restarts. The user sees every action live.

Workflow: `browser_open <url>` (it waits for the load and reports the final URL, title, status and any bot check), then `browser_snapshot` (title, headings, form fields with selectors, clickable elements with refs `e1..`), then `browser_click`, `browser_type`, `browser_fill`, `browser_select` and `browser_wait_for`, then check the result with `browser_snapshot` or `browser_screenshot`. Refs stay valid until the next snapshot or navigation. Every tool takes an optional tab id (`browser_tabs` lists them); a session works in the tabs it opened and closes them with `browser_close` when done.

| Group | Tools |
|---|---|
| Read a page | `browser_snapshot` (scope, section, limit, offset; `section=grid` returns grids as TSV), `browser_extract` (main content as Markdown), `browser_screenshot`, `browser_image`, `browser_download`, `browser_crawl` |
| Act | `browser_click` (by text, ref, selector, icon, grid row or coordinates), `browser_type`, `browser_fill`, `browser_select`, `browser_expand`, `browser_wait_for` (also `eval=<js>`) |
| Debug | `browser_console`, `browser_network`, `browser_network_detail`, `browser_export_har`, `browser_eval`, debugger and breakpoint tools, `browser_storage`, `browser_cookies`, `browser_emulate`, `browser_intercept` |
| Record | `browser_steps` and `browser_steps_export` for the action log, `browser_trace_start` and `browser_trace_stop`, `browser_notes` |

Reading results: each action returns what changed (new URL, title, status) or an error that names the cause, such as the element covering the target or an ambiguous match with a list of candidates and refs. Large output can be written to a file with `saveTo`.

Typical uses: open a local dev server and test a flow end to end, reproduce a bug and read the console and failed requests, compare network calls with the data tools, read documentation pages as Markdown, and record the steps of a manual test as a repeatable script.

Both servers can be combined: drive a form in the browser, then verify the row it created with `sql_run` and the request it sent with `browser_network_detail`.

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

To update:

```
git pull
bun install
bun start
```

To try changes without touching your real data, run a separate copy against `~/.kedalion-dev` (port 27611):

```
bun run dev:window
```

### Start menu and pinning

`bun run install-app` (Windows) puts a **Kedalion** shortcut in the Start menu and on the Desktop, so you can start the app without a terminal. It also registers the `kedalion://` link handler and the notification (toast) identity, and uses the Kedalion icon.

- Find **Kedalion** in the Start menu (search or *All apps*) and right-click it: **Pin to Start** or **More > Pin to taskbar**. The pinned icon and notifications keep the Kedalion name and icon.
- The shortcut launches this checkout (`packages/build/src/start.ts`), so keep the folder where it is, or run `bun run install-app` again after moving it. `git pull` and `bun install` update the app; the shortcut stays valid.
- `bun run uninstall-app` puts back your Claude status lines, removes the shortcuts and restores the registry values it changed (they are recorded in `~/.kedalion/install-manifest.json`).
- With a custom `KEDALION_HOME`, add `--register` to `install-app`.

## First run

Kedalion assumes these tools are installed and set up before you start; it does not install or configure them. `bun run doctor` reports which are found.

Before the first start:

- [ ] `bun` at the version in `.bun-version`, then `bun install` in the checkout.
- [ ] Edge or Chrome installed (Browser view).
- [ ] `claude` installed and signed in with at least one account (Agents view launches and reads its sessions).
- [ ] `git` installed, with `user.name` and `user.email` set (Explorer git panels).
- [ ] `gh` installed and signed in with `gh auth login` (pull requests and tickets).
- [ ] `kubectl` installed, with your clusters in the kubeconfig (Kubernetes tools; Kedalion only reads).

Inside the app, once:

- [ ] Agents view: accept the statusline install for each Claude account. Without it there is no live usage, budget or context data.
- [ ] Settings > Data: add your SQL connections, REST environments and pick the kube context. Secrets go to the vault, never to `config.json`.
- [ ] Optional: `bun run install-app` for the Start menu shortcut, `kedalion://` links and toast notifications (Windows).

### The Claude statusline

Accepting the offer changes `statusLine` in the `settings.json` of every Claude account, after a backup beside it (`settings.json.kedalion-<date>.bak`). Your own status line keeps showing. Each refresh records the account and its email, session id, model, effort, context and limits in `~/.kedalion`; the usage history stays until you delete the account in Kedalion. The statusline sends nothing.

Remove it **before** deleting `~/.kedalion`: Settings > Agents > Accounts, or `bun run uninstall-app` for all accounts (any platform). If the folder is gone already and your status line is blank, copy `statusLine` back from the newest backup that does not mention `kedalion`, or install the statusline again and then remove it: Kedalion reads that backup.

MCP tools need no setup: sessions launched from the Agents view get them while the app runs.

## Data

Everything lives in `~/.kedalion` (override with `KEDALION_HOME`): `kedalion.db`, `config.json`, the vault for secrets, logs and `browser-profile`. The default port is 27610 (`KEDALION_PORT` or `--port` overrides it). Secrets are never logged.

## More

- [CONTRIBUTING.md](CONTRIBUTING.md): commands, layout, adding a view or module, Nocturne sync, releases.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the server, modules and views fit together.
- [docs/NOCTURNE.md](docs/NOCTURNE.md): the design system package and how it is synced.

MIT licence, see [LICENSE.md](LICENSE.md).
