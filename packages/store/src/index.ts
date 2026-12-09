import type { Db, Migration, StorePort, SwapResult } from "@kedalion/core/ports";
import { createBackup } from "./backup";
import { migrate, openStoreDb, userVersion } from "./migrate";
import { swapRestorePending } from "./restore-swap";

export * from "./migrate";
export * from "./backup";
export * from "./restore-swap";
export * from "./config-writer";
export * from "./store-module";

export interface StoreOptions {
  home: string;
  /** The number of migrations this build knows (`open` then rejects a newer db with `DbNewer`). */
  knownVersion: number;
  now?: () => Date;
}

/** The `StorePort` of `@kedalion/core/ports` over a data home. */
export function createStore(opts: StoreOptions): StorePort {
  return {
    open: (file) => openStoreDb(file, opts.knownVersion),
    userVersion,
    migrate: (db: Db, migrations: Migration[], o) => migrate(db, migrations, o),
    backupBeforeMigration(db, oldVersion) {
      createBackup(db, { home: opts.home, preVersion: oldVersion, now: opts.now });
    },
    swapRestorePending: (home): SwapResult => swapRestorePending(home, { knownVersion: opts.knownVersion }),
  };
}
