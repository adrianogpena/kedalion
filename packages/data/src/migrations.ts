import type { Migration } from "@kedalion/core";

/** Migration 1 of `data` (data.md "Stores and secrets"). */
export const dataMigration1: Migration = {
  owner: "data",
  up(db) {
    db.exec(`
      create table sql_connection (
        id text primary key, name text not null, url text not null, user text not null,
        read_only_account integer not null default 0, password_ref text, position integer not null
      );
      create table rest_environment (
        id text primary key, name text not null, hosts text not null default '[]', position integer not null
      );
      create table rest_variable (
        environment_id text not null, name text not null, value text not null default '',
        secret integer not null default 0, enabled integer not null default 1, position integer not null,
        primary key (environment_id, name)
      );
      create table sql_log (
        id integer primary key autoincrement, source text not null check (source in ('ui', 'mcp')),
        caller text not null default '', write integer not null default 0, connection_id text not null,
        sql text not null, at integer not null, ms integer not null default 0, rows integer, error text
      );
      create index sql_log_ring on sql_log (source, write, id);
      create table http_log (
        id integer primary key autoincrement, source text not null check (source in ('ui', 'mcp')),
        caller text not null default '', write integer not null default 0, environment text not null default '',
        method text not null, url text not null, status integer not null default 0, ms integer not null default 0,
        req_size integer not null default 0, res_size integer not null default 0, error text, at integer not null
      );
      create index http_log_ring on http_log (source, write, id);
      create table data_project_default (
        project_id text primary key, connection_id text, environment_id text, kube_context text, kube_namespace text
      );
    `);
  },
};
