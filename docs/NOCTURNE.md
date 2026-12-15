# Nocturne

Nocturne is the design system Kedalion's UI is built on: custom elements (ES modules, light DOM, no React), tokens, an icon sprite and four themes (Ink, Dusk, Slate dark; Paper light; Auto follows the OS).

The source of truth is the Nocturne package in the owner's library (`~/.library/designs/nocturne`: `catalog.json`, `entries/`, `tokens.css`, `base.css`). `packages/nocturne/src` is generated from it. Never edit it by hand, and add missing pieces to Nocturne first, then sync.

## Sync

```
bun scripts/sync-nocturne.ts            # write packages/nocturne/src
bun scripts/sync-nocturne.ts --check    # compare only
```

- The library root is `KEDALION_LIBRARY`, default `~/.library`.
- `packages/nocturne/entries.json` lists the entry ids Kedalion uses. The script adds their `depends_on` from the catalog, in catalog order, and fails on an id the catalog lacks.
- The output is the `.js` and `.d.ts` per element, CSS, the sprite and a generated manifest of entries, scripts and symbols.
- Without the Nocturne package, the script prints "skipped" and exits 0, so CI and a fresh clone never need it. `--check` on a machine with the package exits 1 when the generated files differ.
- `bun run typecheck` runs the `nocturne` check, which verifies the generated folder is consistent.

## Adding an entry

1. If Nocturne lacks the element, add it there and update its catalog.
2. Add the entry id to `packages/nocturne/entries.json`.
3. `bun scripts/sync-nocturne.ts`, then `bun run typecheck`.
4. Import from `packages/nocturne/src/<name>.js` in the view. Tests that mount elements load them first (`loadElements()` in `packages/view-browser/test/elements.ts`).

## Rules for UI code

- Style with Nocturne tokens only; no hard-coded colours.
- App-specific elements live in `packages/ui`, not in `packages/nocturne`.
- Every label is a key in `packages/strings/src/en.ts`; the `strings` check fails on unused keys. There are no translations.
- Rail icons with two tones paint themselves and need `data-flat` on the icon; `app/web/src/views.ts` sets it.
