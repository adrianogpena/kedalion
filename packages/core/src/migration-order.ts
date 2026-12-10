/** The one global migration list is ordered by owner in this order (storage.md); `user_version` counts applied entries. */
export const MIGRATION_ORDER = ["core", "data", "explorer", "agents", "dashboard", "browser"] as const;
export type MigrationOwner = (typeof MIGRATION_ORDER)[number];
