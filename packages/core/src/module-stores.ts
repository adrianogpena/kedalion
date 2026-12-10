import type { DataStore, LaunchLookup } from "@kedalion/contract/data-store";

/**
 * Stores added by modules. A module augments this interface in its own package
 * (`declare module "@kedalion/core" { interface ModuleStores { files: FilesStore } }`)
 * and hands its instance over in `start` with `mctx.fill({ stores: { files } })`.
 */
export interface ModuleStores {
  /** Served by `data`. */
  data: DataStore;
  /** Served by `agents` (P2b); absent until then. */
  launches: LaunchLookup;
}
