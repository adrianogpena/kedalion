import { defineModule, late } from "@kedalion/core";
import { createStoreRoutes, type StoreModuleDeps } from "./store-module";

/** What only the app knows; set it before boot with `storeHost.set(...)`. */
export type StoreHost = Pick<StoreModuleDeps, "openFolder" | "vaultEntries" | "onRestoreStaged" | "now">;

export const storeHost = late<StoreHost>("store host");
const deps = late<StoreModuleDeps>("store module");

export const storeModule = defineModule({
  id: "store",
  routes: createStoreRoutes(() => deps.get()),
  start(mctx) {
    deps.set({
      ...storeHost.get(),
      home: mctx.home,
      db: () => mctx.db,
      knownVersion: mctx.registry.migrations.length,
    });
  },
});
