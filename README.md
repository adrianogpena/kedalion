<p align="center">
  <img src="docs/logo/logo-readme.svg" alt="Kedalion" width="280">
</p>

<p align="center">
  A local-first desktop workbench for developers: Claude Code sessions, files, git, SQL, HTTP, terminals and a browser in one executable.
</p>

<p align="center">
  <a href="https://github.com/adrianogpena/kedalion/releases">Download</a> ·
  <a href="#views">Views</a> ·
  <a href="#run-from-source">Run from source</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

![Agents view with Claude Code sessions per project and a tool panel](docs/agents.png)

- **One file.** Download it and run it. No installer.
- **Local.** The app runs a server on your machine for its own window. Settings and data live in `~/.kedalion`.
- **Made for working with agents.** Run Claude Code sessions beside the tools you use to check their work, and let them use Kedalion's browser and data tools.
- **Yours to arrange.** Dark and light themes, 11 layouts, rebindable keys, command palette (Ctrl+Shift+P), English and Brazilian Portuguese.

## Views

Any view can pop out into its own window.

### Agents

Claude Code sessions, grouped by project, with live status, terminal and chat, usage and a mark on the sessions that need you.

- A project is any folder you pick. Organize them with folders and tags; archive sessions or move them to the trash; sort by hand, by recency or by attention.
- Tool panels dock around the selected session: changes, diff, files, code, review, run, output, terminal, tasks, notes, preview, JSON, scratchpad, trajectory and usage.
- Trajectory shows what a session did: tool calls, subagents and workflow runs, file changes linked to their prompts, failed calls and the costliest prompts.
- Skills has its own page.
- Stopped sessions can resume when selected, and Kedalion can restore your sessions on start.

Needs the Claude Code CLI.

### Dashboard

The first view. Build tabs of configurable panels, starting from presets or your own saved ones.

![Dashboard in the dark theme](docs/dashboard-dark.png)

| Area | Panels |
| --- | --- |
| GitHub | pull requests, issues, Actions, notifications, releases, tracked PRs |
| Jira | issues, counts, sprint board |
| Work | tickets board (linked to PRs, pods and hours), pods (`kubectl`), containers (`podman` or `docker`), timesheet from local Claude and Copilot sessions, meeting checklist |
| Planning | month calendar, sprint, countdowns, agenda from an ICS URL |
| Feeds and utilities | weather, RSS, exchange rates, links, notes, URL health, API value, system |

GitHub and Jira connections are stored on the server side, not in the web app. GitHub falls back to your `gh` CLI login.

<details>
<summary>Light theme</summary>

![Dashboard in the light theme](docs/dashboard-light.png)

</details>

### Explorer

A file browser with git badges, search filters, archives and file compare. Markdown opens in a rich editor with tables, code highlighting, Mermaid diagrams, an outline and HTML export, or as raw source.

![Explorer with the project tree and two open files](docs/explorer.png)

### Git

Status, diffs, staging and applying by hunk, history graph, blame, worktrees and conflict resolution.

![Git view with changed files and a diff](docs/git.png)

### Workbench

An Oracle SQL client with transactions, query history, explain plan and table details. `.sql` files open here from the Explorer.

![Workbench with query results](docs/workbench.png)

### REST

An HTTP client with environments, history, and import from curl and `.http` files.

![REST view with a request and its response](docs/rest.png)

### Terminal

Integrated terminals with grouping, search and clipboard support.

![Terminal view](docs/terminal.png)

### Browser

A built-in browser (headless Edge or Chrome) with tabs, favorites and a DevTools panel. Links open here by default; **Settings > General > Links** sends chosen views or Dashboard panels to your default browser instead.

![Browser view with a demo page](docs/browser.png)

## Tools for Claude Code

Sessions started from Kedalion can use two sets of MCP tools:

| Server | What a session can do |
| --- | --- |
| `kedalion-browser` | Open and drive pages you can watch live, take screenshots, read the console and network, set breakpoints, extract or crawl content |
| `kedalion-data` | Run SQL on your saved connections (read-only unless a write is requested, and writes wait for commit), send HTTP requests with your REST environments, read Kubernetes data with `kubectl` |

## Download

Get the file for your system from [Releases](https://github.com/adrianogpena/kedalion/releases) and run it.

| System | File |
| --- | --- |
| Windows x64 | `Kedalion-<ver>-win-x64.exe` |
| Linux x64, arm64 | `Kedalion-<ver>-linux-x64`, `Kedalion-<ver>-linux-arm64` |
| macOS Intel, Apple silicon | `Kedalion-<ver>-mac-x64`, `Kedalion-<ver>-mac-arm64` |

- **Linux and macOS:** make the file executable first (`chmod +x Kedalion-*`).
- **Native window:** needs WebView2 on Windows (included in Windows 10/11) or WebKitGTK 6.0 on Linux (`sudo apt install libwebkitgtk-6.0-4` on Debian/Ubuntu).
- **Other modes:** `--app` opens an Edge or Chrome app window, `--browser` a browser tab. `--port <n>` sets the port.
- **Updating:** the app does not update itself. Download the newer file and replace the old one.

## Run from source

Requires [Bun](https://bun.sh) 1.3 or newer.

```sh
git clone https://github.com/adrianogpena/kedalion.git
cd kedalion
bun install
bun run dev
```

Open the URL the server prints. `bun run build` builds the executable for your machine into `app/release/`, and `bun run build --target all` builds every system. [CONTRIBUTING.md](CONTRIBUTING.md) has the other scripts, the code layout and the release steps.

## Layouts

A layout changes the look and where the navigation sits. Under **Settings > Appearance** you can pick a preset (original, dense, calm, material, blueprint, transit, islands, modeline, ribbon, ledger or atlas), then adjust navigation, skin, density, dock position, icons and per-view arrangements. The [layout gallery](docs/LAYOUTS.md) shows them in dark and light.

![Settings view](docs/settings.png)

## Known limitations

- The system tray is Windows only; the [shell used by the app](docs/shell-decision.md) has no cross-platform tray.
- The Workbench supports Oracle only.

## License

[MIT](LICENSE.md)
