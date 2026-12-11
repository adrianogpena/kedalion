import type { Db } from "@kedalion/core";

export interface NoteTemplate {
  id: string;
  name: string;
  body: string;
}

export const MAX_TEMPLATES = 50;
const MAX_BODY = 200_000;

export function readTemplates(db: Db): NoteTemplate[] {
  return db.all<NoteTemplate>("SELECT id, name, body FROM note_template ORDER BY position, rowid");
}

/** The valid entries of a payload list: id and name set, name up to 100 and trimmed, body up to 200000, ids unique, at most 50. */
export function parseTemplates(raw: unknown): NoteTemplate[] {
  const out: NoteTemplate[] = [];
  if (!Array.isArray(raw)) return out;
  const seen = new Set<string>();
  for (const r of raw) {
    if (out.length >= MAX_TEMPLATES) break;
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.slice(0, 100) : "";
    const name = typeof o.name === "string" ? o.name.slice(0, 100).trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, body: typeof o.body === "string" ? o.body.slice(0, MAX_BODY) : "" });
  }
  return out;
}

export function writeTemplates(db: Db, templates: NoteTemplate[]): NoteTemplate[] {
  db.transaction(() => {
    db.run("DELETE FROM note_template");
    templates.forEach((t, i) => db.run("INSERT INTO note_template (id, name, body, position) VALUES (?, ?, ?, ?)", [t.id, t.name, t.body, i]));
  });
  return templates;
}
