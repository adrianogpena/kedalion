# Cutover from Kedalion 1.x

Kedalion 2 reads the 1.x data once, leaves the 1.x files untouched and replaces the external registrations the old app wrote. Rollback stays possible.

## Rehearse in a scratch home

```
set KEDALION_HOME=%USERPROFILE%\.kedalion-rehearsal
set KEDALION_PORT=27612
bun run import --from %USERPROFILE%\.kedalion
bun start --foreground
```

`bun run import [--from <home>] [--final] [--force]` only marks a run pending; the next start runs it, before the Worker. Both refuse while Kedalion runs. A start never imports on its own. A run is idempotent: sources are keyed by path and content hash, one transaction each, and the old files are only read. After a run, `<home>/migration-report.json` lists counts per source and the path and message of each dropped item, never a value.

`bun run doctor` reports an import skipped after two failed attempts.

## Sources

`settings.json` (to `config.json`, dropped keys listed in the report), `secrets.json` (to the vault; values are never printed), connections and environments, SQL and REST history, projects, editors, window state, the `grid/` stores (Dashboard tables, timesheet, FX history), the `agents/` stores, the statusline state, and the Browser favorites and targets. `browser-profile` is not copied: Kedalion 2 uses `~/.kedalion/browser-profile` in place, with the old app closed. Not imported: `agents/seven-day-history.json`, the Explorer open-tab list, `app-profile/`.

## Final import

1. Close the old app.
2. `bun run import --final`, then `bun start`.
3. Afterwards `import` refuses without `--force`, so a later run cannot overwrite data changed in the new app.

## Registrations

`bun run install-app` replaces what the old app registered and records the previous values in a manifest:

- the HKCU Run key (removed; Kedalion 2 has no autostart),
- the `kedalion://` protocol key (repointed to the new launcher),
- the toast registration (AppUserModelId, name and icon),
- the `statusLine` entry of each `~/.claude*/settings.json` (pointed at the wrapper in `~/.kedalion/statusline/`, the chained `previous` kept, a timestamped backup written),
- Start menu and Desktop shortcuts to the old exe.

A non-default `KEDALION_HOME` writes none of this unless `--register` is given.

## `kedalion://` links

Navigation only; unknown verbs are ignored and logged; the link is one argv, capped at 2048 characters.

| Verb | Effect |
|---|---|
| `explorer?path=` | open a file or folder in Explorer |
| `session?id=` | focus an Agents session |
| `browser?url=` | open an http or https URL in a Browser tab; `&external=1` opens it in the OS browser |
| `view?id=` | switch to `dashboard`, `agents`, `explorer`, `browser` or `settings` |
| `focus` | bring the main window forward |

## Rollback

Kedalion 2 writes only new files (`kedalion.db`, `config.json`, `mcp.json`, `statusline/`, `shell/`, `logs/`). The exceptions are `instance.json` and its lock, the `statusLine` entries (restored by `bun run uninstall-app`), `browser-profile` and `agents/approved-hooks.json` (appended only). To go back: `bun run uninstall-app`, start the old exe. The old app will not see usage the new one ingested.

## Acceptance before the override

- Per-source counts and hashes match the manifest.
- A Claude session launched from Kedalion 2 sees the `kedalion-data` and `kedalion-browser` tools.
- The statusline updates usage.
- A toast click-through works.
- `kedalion://` hands off to the running app.
- `uninstall-app` and the old exe were tested once.
- `bun run typecheck`, `bun test` and `bun start --smoke` pass.

Only then, with the owner's OK, `origin/main` is overridden and `kedalion-v2.0.0` is tagged.
