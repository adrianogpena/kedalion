import { route } from "@kedalion/contract";
import { defineModule, type ModuleDef, type RouteImpl } from "@kedalion/core";
import type { Db } from "@kedalion/core/ports";
import { z } from "../../contract/node_modules/zod";
import { backupsDir, createBackup, listBackups, stageRestore, type VaultEntry } from "./backup";

export interface StoreModuleDeps {
  home: string;
  /** The live db (opened by boot); called per request. */
  db(): Db;
  /** The number of migrations this build knows. */
  knownVersion: number;
  /** All vault refs with their values; an undecryptable one has `value` undefined. */
  vaultEntries?(): VaultEntry[] | Promise<VaultEntry[]>;
  openFolder(path: string): void | Promise<void>;
  /** Called after `backup.restore` staged the folder (the app then quits through the quit guard). */
  onRestoreStaged?(): void;
  now?: () => Date;
}

export const backupList = route({
  id: "backup.list",
  input: z.object({}),
  output: z.array(z.object({ id: z.string(), createdAt: z.string(), hasVault: z.boolean(), sizeBytes: z.number() })),
});
export const backupNow = route({ id: "backup.now", input: z.object({}), output: z.object({ id: z.string() }) });
export const backupRestore = route({
  id: "backup.restore",
  input: z.object({ id: z.string().optional() }),
  output: z.object({ ok: z.literal(true) }),
});
export const backupExportVault = route({
  id: "backup.exportVault",
  input: z.object({ passphrase: z.string().min(1) }),
  output: z.object({ id: z.string(), unreadable: z.number() }),
});
export const backupOpenFolder = route({ id: "backup.openFolder", input: z.object({}), output: z.object({ ok: z.literal(true) }) });

export function createStoreModule(deps: StoreModuleDeps): ModuleDef {
  return defineModule({ id: "store", routes: createStoreRoutes(() => deps) });
}

/** The backup routes over deps that may arrive late (static module: filled in `start`). */
export function createStoreRoutes(getDeps: () => StoreModuleDeps): RouteImpl[] {
  const deps = new Proxy({} as StoreModuleDeps, { get: (_t, k) => Reflect.get(getDeps(), k) });
  return [
    { def: backupList, handler: () => listBackups(deps.home) },
    {
      def: backupNow,
      handler: () => ({ id: createBackup(deps.db(), { home: deps.home, now: deps.now }).id }),
    },
    {
      def: backupRestore,
      handler: (input: { id?: string }) => {
        stageRestore(deps.home, input.id, deps.knownVersion);
        deps.onRestoreStaged?.();
        return { ok: true };
      },
    },
    {
      def: backupExportVault,
      handler: async (input: { passphrase: string }) => {
        const entries = (await deps.vaultEntries?.()) ?? [];
        const r = createBackup(deps.db(), {
          home: deps.home,
          now: deps.now,
          vault: { passphrase: input.passphrase, entries },
        });
        return { id: r.id, unreadable: r.unreadable };
      },
    },
    {
      def: backupOpenFolder,
      handler: async () => {
        await deps.openFolder(backupsDir(deps.home));
        return { ok: true };
      },
    },
  ];
}
