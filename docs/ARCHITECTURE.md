# Architecture

One Bun process serves one HTTP and WebSocket port and runs a native window (webview-bun) on it. All behaviour is in headless modules; views are thin Nocturne clients.

## Process and lifetime

- `bun start` (`packages/build/src/start.ts`) builds `app/web/dist` when sources changed, then runs `app/server/main.ts` detached. `--foreground`, `--smoke`, `--no-open`, `--dev` and `--help` keep it in the console.
- `main.ts` attaches the Windows Job Object (children die with the app), parses flags and calls `run` in `app/server/run.ts`, which does the start-up steps in a fixed order: instance lock and hand-off, listen, db open and migrations, crash decision, pending import, workers, MCP token, collectors, window. `bun start --smoke` asserts the order.
- One instance only. A second start hands its `kedalion://` link or a focus request to the running one (`POST /api/instance/open`, secret in `instance.json`) and exits.
- Closing the main window quits everything. The quit guard asks first when sessions work, Explorer tabs are dirty, a SQL transaction is pending or an acting MCP call is running. A crash or logoff restores as if never closed, behind a crash-loop guard.

## Modules

A module is one `defineModule(...)` call in `packages/<pkg>/src/module.ts` or `src/modules/<id>.ts` (`packages/core/src/registry.ts`). It owns its routes, WebSocket topics, settings group, migrations, MCP tools, `start`, `quitGuard`, `onQuit` and `restore`. The registry builds the route table, the topic list and the tool list; `scripts/gen-client.ts` writes them to `packages/core/src/generated/client.ts` so the web client is typed, and the `registry` check fails when that file is stale.

Every boundary is a zod schema in `packages/contract`: inputs we own are strict, data read from others (Claude JSONL, kubectl, GitHub, Jira) is loose and picks only what is used.

## Storage

`kedalion.db` (sqlite behind a `Db` interface in `store`), `config.json` (strict zod parse per patch; a failing patch saves nothing), the vault (DPAPI on Windows, Keychain on macOS), `logs/`, `browser-profile/`, `mcp.json`, `statusline/` and `shell/`. The data folder is `~/.kedalion` or `KEDALION_HOME`.

## Platform quarantine

`Bun.*`, `bun:*`, `import.meta.dir` and webview-bun appear only in `packages/platform` (and `packages/build`, plus tests). OS code is one implementation per OS under `platform/win` and `platform/mac`: paths, vault, permissions, `kedalion://`, the shell host, browser launch and lifetime, statusline wrapper.

## Web client

`app/web/src/main.ts` loads Nocturne CSS and the sprite, starts the session (`startSession`, token), opens the socket, mounts overlays and keys, registers each view (`registerDashboardView`, `registerAgentsView`, `registerExplorerView`, `registerBrowserView`) and mounts the shell. `packages/ui` holds the shell (rail, view area), Settings, overlays, the keybinding model and the `rpc`, `socket` and `router` clients. A view registers itself with `registerView({ id, title, icon, mount })`.

A pop-out is a second window showing one view: nav hidden, a gear for that view's settings only. One view exists once, so a popped-out view leaves the main window.

## MCP

`packages/mcp` serves `kedalion-data` (`/mcp/data`: SQL, REST, Kubernetes read-only) and `kedalion-browser` (`/mcp/browser`) from the same port with a per-start token. Sessions the app launches get the token and session id through the environment; `mcp.json` holds placeholders only.

## Dev isolation

`KEDALION_HOME` and `KEDALION_PORT` redirect everything. `bun run dev:window` uses `~/.kedalion-dev` and port 27611. A non-default home never writes external registrations (shortcuts, protocol key, statusline) unless `--register` is given.
