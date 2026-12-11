import type { Migration } from "@kedalion/core";

const EXAMPLE_BODY = [
  "---",
  "id: {{key}}",
  "title: {{title}}",
  "url: {{url}}",
  "---",
  "",
  "# {{key}} {{title}}",
  "",
  "- [ ] Understand the request",
  "- [ ] Implement the change",
  "- [ ] Test it",
  "- [ ] Open the pull request",
  "",
].join("\n");

const DDL = `
CREATE TABLE IF NOT EXISTS dashboard_layout (
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('layout', 'preset', 'broken')),
  name TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (id, kind)
);
CREATE TABLE IF NOT EXISTS dashboard_connection (
  id TEXT NOT NULL PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  base_url TEXT NOT NULL DEFAULT '',
  user TEXT,
  token_ref TEXT
);
CREATE TABLE IF NOT EXISTS tracked_pr (
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, repo, number)
);
CREATE TABLE IF NOT EXISTS daily (
  kind TEXT NOT NULL CHECK (kind IN ('todo', 'scratch', 'snippet')),
  id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, id)
);
CREATE TABLE IF NOT EXISTS meeting (
  position INTEGER NOT NULL PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  spoken_day TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS note_template (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ticket (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('ticket', 'memory', 'ignored')),
  key TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ticket_kind_key ON ticket (kind, key);
`;

/** Migration 1 of `dashboard` (dashboard.md L261-269): the seven tables and the neutral example note template. */
export function dashboardMigrations(): Migration[] {
  return [
    {
      owner: "dashboard",
      up(db) {
        db.exec(DDL);
        db.run("INSERT OR IGNORE INTO note_template (id, name, body, position) VALUES (?, ?, ?, 0)", ["example", "Example", EXAMPLE_BODY]);
      },
    },
  ];
}
