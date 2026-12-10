/**
 * Stores added by modules. A module augments this interface in its own package
 * (`declare module "@kedalion/core" { interface ModuleStores { files: FilesStore } }`)
 * and hands its instance over in `start` with `mctx.fill({ stores: { files } })`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: module augmentation target
export interface ModuleStores {}
