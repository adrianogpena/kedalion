# Contributing

Developer guide. For what Kedalion is and how to run it, see [README.md](README.md).

## Requirements

Bun at the version in `.bun-version` (CI reads the same file). `bun install` once per clone and after `git pull`; it also fetches webview-bun's native library. The window needs WebView2 on Windows.

## Commands

Run at the repo root.

| Command | What it does |
|---|---|
| `bun start` | Builds the web bundle when needed, starts server and window detached. `--foreground` keeps logs in the console; `--no-open` prints the launch URL only; `--port <n>`; `--help` lists all flags. |
| `bun start --smoke` | Boots without a window in a temp home, checks the start-up steps and exits. CI runs it on Windows and macOS. |
| `bun run dev` | Builds the web bundle, rebuilds on change, runs the server with `bun --watch` (`--dev --no-open`). Open the printed URL. |
| `bun run dev:window` | Builds, then runs the app with a window in this console against `~/.kedalion-dev` on port 27611, so the real `~/.kedalion` stays untouched. User checks happen here. |
| `bun run build:web` | Bundles the widgets into `app/web/dist` (git-ignored). |
| `bun run typecheck` | `tsc` for the server and web projects, then `scripts/check.ts` (see [Checks](#checks)). |
| `bun test` | All unit and integration tests. |
| `bun run doctor` | Reports Bun, WebView2, Edge/Chrome, `git`, `claude`, `gh`, `kubectl`, container tools, the archive Worker, a skipped import, stale lock files, the last crash marker and the toast registration. Changes nothing; exit 1 only on FAIL. |
| `bun run install-app` / `uninstall-app` | Shortcuts, `kedalion://` handler, toast registration; recorded in a manifest so it is reversible. A non-default home needs `--register`. |
| `bun run import [--from <home>] [--final] [--force]` | Marks an import from the 1.x data pending; the next start runs it. See [docs/CUTOVER.md](docs/CUTOVER.md). |
| `bun scripts/gen-client.ts` | Regenerates `packages/core/src/generated/client.ts` (route, topic and tool lists) from the modules. |
| `bun scripts/sync-nocturne.ts [--check]` | Regenerates `packages/nocturne/src` from the Nocturne package. See [docs/NOCTURNE.md](docs/NOCTURNE.md). |
| `bun scripts/screenshot.ts --out <folder>` | One PNG per view and theme in headless Edge/Chrome, with its own temp home and port. Flags: `--views`, `--themes`, `--seed`, `--profile`, `--sql`, `--prep`, `--size`, `--wait`, `--eval`, `--no-build`, `--port`. Never run it without the owner's OK. |
| `bash scripts/docs-shots.sh <outdir> [--no-build]` | The README images (dashboard, agents, trajectory, usage, explorer, settings, ink theme; trajectory and usage land in `<outdir>/traj` and `<outdir>/usage`) from invented demo data: git projects, fake Claude transcripts and a seeded layout, built in `C:/Users/Public/kedalion-demo` and removed afterwards. Copy the checked PNGs to `docs/`. Never run it without the owner's OK. |
| `bun scripts/align-check.ts` | Alignment check of every view, theme, menu and Settings page in headless Edge/Chrome (own temp home and port): buttons, tabs, chips, badges and inputs centered in their row and in themselves, icon on the text's middle line, shared baseline, same edge down a list. Run it after adding or changing a button. Exit 1 on findings; intended ones go in `scripts/align/ignore.ts` with a reason, or `data-align-ignore` on the element. Flags: `--views`, `--themes`, `--seed`, `--no-states`, `--no-settings`, `--report-only`, `--json`, `--no-build`, `--port`. |

Environment: `KEDALION_HOME` (data folder), `KEDALION_PORT`, `KEDALION_LIBRARY` (Nocturne source for the sync).

## Layout

```
app/
  server/       process entry (main.ts), run.ts (start-up order), compose, windows, toasts, quit, restore, links
  web/src/      main.ts: registers each view and mounts the shell; views.ts, dev page
  test/         app tests, integration and import tests
packages/
  contract/     zod schemas for every boundary (RPC, topics, tool args, config)
  core/         module registry, boot, config, auth, bus topics, migrations
  store/        sqlite (Db interface), vault, the 1.x importer (src/import)
  platform/     the only place for Bun-only APIs and OS code: win/, mac/, shell host, paths, process, vault
  proc/ files/ git/ cdp/ lex/    shared server helpers and headless services
  agents/ browser/ collectors/ dashboard/ data/ explorer/ terminal/    headless modules
  sql/ http/ kube/ mcp/    the kedalion-data modules and the MCP server
  nocturne/     generated design system (do not edit)
  ui/           Nocturne-based app elements: shell, settings, overlays, keys, rpc/socket/router client
  editor/ xterm/    imperative widgets (CodeMirror, Milkdown; xterm)
  strings/      one English literal file
  view-*/       one package per view: dashboard, agents, browser, explorer
  build/        the scripts behind bun start, dev, doctor, install-app, import
scripts/        check.ts and checks/, gen-client, sync-nocturne, screenshot, align-check (+ align/)
```

Packages export TypeScript source; there is no package build step. Everything is private. The four `view-*` packages are leaves: only `app/` imports them.

## Checks

`bun run typecheck` ends with `scripts/check.ts`, which runs every file in `scripts/checks/`:

| Check | Fails when |
|---|---|
| `quarantine` | `Bun.*`, `bun:*`, `import.meta.dir/main` or webview-bun appear outside `packages/platform` and `packages/build` |
| `boundaries` | code imports a path of the old app that was not ported |
| `deps` | a runtime dependency is not on the allowed list |
| `web-imports` | web code imports a server-only package |
| `registry` | `generated/client.ts` is out of date (run `bun scripts/gen-client.ts`) |
| `strings` | a key of `packages/strings/src/en.ts` is unused |
| `nocturne` | `packages/nocturne/src` is inconsistent |

Tooltips: an icon-only button (no visible text) needs an `aria-label`; `mountLabelTooltips` (`packages/ui/src/core/tooltips.ts`) copies it to `title`. One with no label or title logs `tooltip: icon-only control has no aria-label or title` as a console error (the same check, `unnamedIconControls`, is unit-tested).

CI (`.github/workflows/ci.yml`) runs `bun install --frozen-lockfile`, `bun run typecheck`, `bun test` and `bun start --smoke` on Windows and macOS.

Tests use `bun:test`. A test that mounts Nocturne elements loads them first (see `packages/view-browser/test/elements.ts`). Tests delete only their own `mkdtemp` folders.

## Adding a module (server side)

One file per module: `packages/<pkg>/src/module.ts` or `packages/<pkg>/src/modules/<id>.ts`, exporting `defineModule({ id, routes, topics, settings, migrations, tools, start, quitGuard, onQuit, restore })`. The registry finds it by that path.

1. Declare tables in `migrations`; the module owns them.
2. Add routes and topics with zod schemas from `contract`. Every MCP tool needs an explicit `readOnlyHint`.
3. Run `bun scripts/gen-client.ts` and commit the generated file.
4. Settings groups are zod objects with metadata (label, default, `needsRestart`); `config.json` reads are strict.
5. `bun run typecheck`, then the module's tests.

## Adding a view

A view is a `packages/view-<id>` package that exports a `register<Id>View()` function. Follow `view-explorer`.

1. `package.json` with `exports` of `./src/index.ts` and dependencies on `contract`, `nocturne`, `strings`, `ui` only.
2. `src/host/register.ts` calls `registerView({ id, title, icon, mount(el) { ...; return unmount } })` from `ui/src/core/registry`, and registers its settings pages and commands. It returns one function that undoes everything.
3. Labels go in `packages/strings/src/en.ts`; there are no translations and no inline text.
4. Server data comes through `rpc(...)` and `onTopic(...)` from `ui/src/core/`; the matching module is in a headless package.
5. In `app/web/src/main.ts` import the package and call its register function before `mountShell`. Add the view id to `VIEW_IDS` in `packages/core/src/link.ts` (the `kedalion://view?id=` list) and to the screenshot script's `VIEWS`.
6. Add any new Nocturne entries to `packages/nocturne/entries.json` and sync (see below). Add the package to `dirs` and `webPackages` in `scripts/checks/web-imports.ts`.
7. Tests next to the code; element tests call `loadElements()` first.

Dashboard panels are smaller: `registerPanel({ kind, ... })` in `packages/view-dashboard/src/registry.ts`, called from the panel group's register function.

## Nocturne sync

`packages/nocturne/src` is generated from the Nocturne package in `~/.library/designs/nocturne`. Never edit it by hand. Add an entry id to `packages/nocturne/entries.json` (dependencies follow from the catalog), then `bun scripts/sync-nocturne.ts`. `--check` compares instead of writing and skips when the package is absent. Details: [docs/NOCTURNE.md](docs/NOCTURNE.md).

## Releases

Kedalion is not compiled and has no release assets. A release is a git tag `kedalion-v<version>` (the first of this line is `kedalion-v2.0.0`), with the version in the root `package.json` matching. There is no in-app updater: users `git pull`, `bun install`, `bun start`. Before tagging, `bun run typecheck`, `bun test` and `bun start --smoke` pass and the acceptance list in [docs/CUTOVER.md](docs/CUTOVER.md) was checked.
