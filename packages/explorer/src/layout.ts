import type { Db } from "@kedalion/core";

export function getLayout(db: Db): unknown | null {
  const row = db.get<{ json: string }>("select json from explorer_layout where id = 1");
  if (!row) return null;
  try {
    return JSON.parse(row.json) as unknown;
  } catch {
    return null;
  }
}

export function setLayout(db: Db, json: unknown): void {
  db.run(
    "insert into explorer_layout (id, json, updated_at) values (1, ?, ?) on conflict(id) do update set json = excluded.json, updated_at = excluded.updated_at",
    [JSON.stringify(json), Date.now()],
  );
}
