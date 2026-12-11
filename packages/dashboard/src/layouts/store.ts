import type { Db, ModuleContext, Unsubscribe } from "@kedalion/core";
import { dashboardInvalid } from "../base/errors";
import type { LayoutItem, LayoutState, LayoutStore, PanelKind, Preset, VaultRef } from "../types";
import { DEFAULT_LAYOUT_NAME, MAX_PRESETS, VAULT_REF, checkPreset, isRecord, panelRef, presetRef, validId, validateState } from "./validate";

export const SECRET_REFS_KEY = "kedalion.dashboard.secretRefs";
const MAX_SECRET = 4096;

export interface LayoutStoreDeps {
  db: Db;
  vault: ModuleContext["vault"];
  /** Remembers the vault refs ever written (ui_state key `kedalion.dashboard.secretRefs`): the vault port cannot list its keys. */
  uiState: ModuleContext["ctx"]["stores"]["uiState"];
  kinds(): readonly PanelKind[];
}

interface Row {
  id: string;
  kind: string;
  name: string;
  position: number;
  active: number;
  body: string;
}

const defaultState = (): LayoutState => ({ active: "default", layouts: [{ id: "default", name: DEFAULT_LAYOUT_NAME, items: [] }] });
const VAULT_IN_TEXT = /"\$vault"\s*:\s*"([^"]+)"/g;

export function createLayoutStore(deps: LayoutStoreDeps): LayoutStore {
  const { db, vault, uiState } = deps;
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  const locked = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };
  const kindMap = () => new Map(deps.kinds().map((k) => [k.id, k]));

  const rowsOf = (kind: string): Row[] => db.all<Row>("SELECT id, kind, name, position, active, body FROM dashboard_layout WHERE kind = ? ORDER BY position, rowid", [kind]);

  const readRefs = (): string[] => {
    const v = uiState.get(SECRET_REFS_KEY).value?.refs;
    return Array.isArray(v) ? v.filter((r): r is string => typeof r === "string") : [];
  };
  const writeRefs = (refs: string[]) => uiState.put(SECRET_REFS_KEY, { refs: [...new Set(refs)] });
  const remember = (add: string[]) => {
    if (!add.length) return;
    const cur = readRefs();
    const fresh = add.filter((r) => !cur.includes(r));
    if (fresh.length) writeRefs([...cur, ...fresh]);
  };

  /** The stored layouts, or the default one and whether the rows could not be read. */
  function read(): { state: LayoutState; unreadable: boolean; stored: boolean } {
    const rows = rowsOf("layout");
    if (rows.length === 0) return { state: defaultState(), unreadable: false, stored: false };
    try {
      const raw = {
        active: rows.find((r) => r.active === 1)?.id,
        layouts: rows.map((r) => ({ id: r.id, name: r.name, items: JSON.parse(r.body) as unknown })),
      };
      return { state: validateState(raw, deps.kinds()), unreadable: false, stored: true };
    } catch {
      return { state: defaultState(), unreadable: true, stored: true };
    }
  }

  /** Vault refs named in the text of stored rows (layouts and broken copies). */
  function namedRefs(kinds: string[]): Set<string> {
    const out = new Set<string>();
    for (const k of kinds) {
      for (const r of rowsOf(k)) for (const m of r.body.matchAll(VAULT_IN_TEXT)) out.add(m[1]!);
    }
    return out;
  }

  /** Copies a vault entry to its canonical ref when the config names another one; returns the ref the config must name. */
  async function normaliseRef(value: unknown, canonical: string): Promise<VaultRef | ""> {
    if (!isRecord(value) || typeof value.$vault !== "string") return "";
    const ref = value.$vault;
    if (ref === canonical) return { $vault: canonical };
    const secret = await vault.get(ref);
    if (secret !== undefined) {
      await vault.set(canonical, secret);
      return { $vault: canonical };
    }
    return (await vault.get(canonical)) !== undefined ? { $vault: canonical } : "";
  }

  async function normaliseConfig(kind: PanelKind | undefined, config: Record<string, unknown> | undefined, canonical: (key: string) => string, written: string[]) {
    if (!kind || !config) return config;
    const next = { ...config };
    for (const f of kind.fields) {
      if (!f.secret || next[f.key] === undefined || next[f.key] === "") continue;
      const ref = canonical(f.key);
      const value = await normaliseRef(next[f.key], ref);
      next[f.key] = value;
      if (value !== "") written.push(ref);
    }
    return next;
  }

  function brokenCopy(): void {
    const rows = rowsOf("layout");
    const used = new Set(rowsOf("broken").map((r) => r.id));
    let n = used.size + 1;
    for (const r of rows) {
      while (used.has(`broken-${n}`)) n++;
      const id = `broken-${n}`;
      used.add(id);
      db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES (?, 'broken', ?, ?, ?, ?)", [id, r.name, r.position, r.active, r.body]);
    }
  }

  async function dropEntries(prefix: string, keep: (ownerId: string) => boolean, protectedRefs: Set<string>) {
    const refs = readRefs();
    const gone = refs.filter((r) => {
      if (!r.startsWith(prefix) || protectedRefs.has(r)) return false;
      const owner = r.slice(prefix.length).split(":")[0] ?? "";
      return !keep(owner);
    });
    if (!gone.length) return;
    for (const r of gone) await vault.remove(r);
    writeRefs(refs.filter((r) => !gone.includes(r)));
  }

  const changed = () => {
    for (const cb of [...listeners]) cb();
  };

  function items(): LayoutItem[] {
    const { state } = read();
    const ordered = [...state.layouts].sort((a, b) => Number(b.id === state.active) - Number(a.id === state.active));
    return ordered.flatMap((l) => l.items);
  }

  return {
    get() {
      const { state, unreadable } = read();
      return { state, unreadable };
    },

    save(raw: unknown): Promise<LayoutState> {
      return locked(async () => {
        const state = validateState(raw, deps.kinds());
        const kinds = kindMap();
        const written: string[] = [];
        const layouts: LayoutState["layouts"] = [];
        for (const l of state.layouts) {
          const items: LayoutItem[] = [];
          for (const it of l.items) {
            const config = await normaliseConfig(kinds.get(it.kind), it.config, (key) => panelRef(l.id, it.id, key), written);
            items.push(config === undefined ? it : { ...it, config });
          }
          layouts.push({ ...l, items });
        }
        const next: LayoutState = { active: state.active, layouts };
        remember(written);

        const before = read();
        db.transaction(() => {
          if (before.unreadable) brokenCopy();
          db.run("DELETE FROM dashboard_layout WHERE kind = 'layout'");
          next.layouts.forEach((l, position) => {
            db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES (?, 'layout', ?, ?, ?, ?)", [
              l.id,
              l.name,
              position,
              l.id === next.active ? 1 : 0,
              JSON.stringify(l.items),
            ]);
          });
        });
        const ids = new Set(next.layouts.map((l) => l.id));
        await dropEntries("dashboardPanels:", (id) => ids.has(id), namedRefs(["broken"]));
        changed();
        return next;
      });
    },

    presets(): Preset[] {
      const kinds = kindMap();
      const out: Preset[] = [];
      for (const r of rowsOf("preset")) {
        try {
          const body = JSON.parse(r.body) as Record<string, unknown>;
          const p = checkPreset({ ...body, id: r.id, name: r.name }, kinds);
          if (p) out.push(p);
        } catch {
          // an unreadable preset row is skipped
        }
      }
      return out;
    },

    savePresets(raw: unknown): Promise<Preset[]> {
      return locked(async () => {
        if (!Array.isArray(raw)) throw dashboardInvalid("presets: must be a list.");
        if (raw.length > MAX_PRESETS) throw dashboardInvalid(`presets: must hold at most ${MAX_PRESETS} presets.`);
        const kinds = kindMap();
        const seen = new Set<string>();
        const list: Preset[] = [];
        const written: string[] = [];
        for (const entry of raw as unknown[]) {
          const p = checkPreset(entry, kinds);
          if (!p || seen.has(p.id)) continue;
          seen.add(p.id);
          const config = await normaliseConfig(kinds.get(p.kind), p.config, (key) => presetRef(p.id, key), written);
          list.push(config === undefined ? p : { ...p, config });
        }
        remember(written);
        db.transaction(() => {
          db.run("DELETE FROM dashboard_layout WHERE kind = 'preset'");
          list.forEach((p, position) => {
            const { id, name, ...body } = p;
            db.run("INSERT INTO dashboard_layout (id, kind, name, position, active, body) VALUES (?, 'preset', ?, ?, 0, ?)", [id, name, position, JSON.stringify(body)]);
          });
        });
        await dropEntries("dashboardPresets:", (id) => seen.has(id), new Set());
        return list;
      });
    },

    setSecret(layoutId: string, itemId: string, key: string, value: string): Promise<VaultRef | ""> {
      return locked(async () => {
        for (const [n, v] of [["layoutId", layoutId], ["itemId", itemId], ["key", key]] as const) {
          if (!validId(v)) throw dashboardInvalid(`${n}: must be 1-64 letters, digits, dots, dashes or underscores.`);
        }
        if (typeof value !== "string" || value.length > MAX_SECRET) throw dashboardInvalid(`value: must be text of at most ${MAX_SECRET} characters.`);
        const ref = panelRef(layoutId, itemId, key);
        if (!VAULT_REF.test(ref)) throw dashboardInvalid("ref: is not a valid vault reference.");
        if (value === "") {
          await vault.remove(ref);
          writeRefs(readRefs().filter((r) => r !== ref));
          return "";
        }
        remember([ref]);
        await vault.set(ref, value);
        return { $vault: ref };
      });
    },

    items,
    firstItemOfKind: (kind: string) => items().find((i) => i.kind === kind),

    sweepSecrets(): Promise<void> {
      return locked(async () => {
        const named = namedRefs(["layout", "broken"]);
        const refs = readRefs();
        const gone = refs.filter((r) => r.startsWith("dashboardPanels:") && !named.has(r));
        if (!gone.length) return;
        for (const r of gone) await vault.remove(r);
        writeRefs(refs.filter((r) => !gone.includes(r)));
      });
    },

    onChange(cb): Unsubscribe {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
