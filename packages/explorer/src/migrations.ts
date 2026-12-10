import type { Migration } from "@kedalion/core";

/** Migration 1 of `explorer` (explorer.md "Tables"). */
export const explorerMigration1: Migration = {
  owner: "explorer",
  up(db) {
    db.exec(`
      create table if not exists explorer_layout (
        id integer primary key check (id = 1), json text not null, updated_at integer not null
      );
    `);
  },
};
