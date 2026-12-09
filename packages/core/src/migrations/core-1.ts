import type { Migration } from "../ports";

export const CORE_TABLES = [
  "app_state",
  "runtime_state",
  "import_run",
  "window_state",
  "editors",
  "file_dialog",
  "ui_state",
  "projects",
  "tool_call",
  "collector_cache",
] as const;

/** Core migration 1: every core table (app.md "Core tables"). */
export const coreMigration1: Migration = {
  owner: "core",
  up(db) {
    db.exec(`
      create table app_state (key text primary key, value text);
      create table runtime_state (key text primary key, value text, updated_at integer);
      create table import_run (
        source text not null, hash text not null, at integer not null, counts text,
        primary key (source, hash)
      );
      create table window_state (
        id text primary key,
        kind text not null check (kind in ('main', 'popout')),
        view text,
        x integer, y integer, w integer, h integer,
        maximized integer not null default 0,
        open integer not null default 0
      );
      create table editors (id text primary key check (id in ('vscode', 'intellij')), path text not null);
      create table file_dialog (key text primary key, value text);
      create table ui_state (key text primary key, value text not null);
      create table projects (
        id text primary key, path text not null, name text not null, position integer not null
      );
      create table tool_call (
        id text primary key, at integer not null, tool text not null, caller text,
        ms integer, ok integer not null default 0, chars integer
      );
      create index tool_call_at on tool_call (at);
      create table collector_cache (key text primary key, value text, fetched_at integer, etag text);
    `);
  },
};

export const coreMigrations: Migration[] = [coreMigration1];
