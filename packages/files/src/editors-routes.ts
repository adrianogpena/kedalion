import { stat } from "node:fs/promises";
import { AppError, route } from "@kedalion/contract";
import { late, type Db, type RouteImpl } from "@kedalion/core";
import { EDITOR_NAMES, type EditorId, editors, type OpenInEditorOptions } from "@kedalion/platform/editors";
import { PlatformError } from "@kedalion/platform/vault";
import { z } from "zod";
import { badRequest } from "./confine";
import { fsHolder } from "./holder";

export interface EditorDeps {
  db: Pick<Db, "all" | "run">;
  dialog: { takeOpened(path: string): boolean };
  find(id: EditorId): Promise<string | null>;
  open(id: EditorId, exe: string, opts: OpenInEditorOptions): void;
  platform?: NodeJS.Platform;
}

export const editorDeps = late<EditorDeps>("files editors");

export const defaultEditorDeps = (db: EditorDeps["db"], dialog: EditorDeps["dialog"]): EditorDeps => ({
  db,
  dialog,
  find: (id) => editors.find(id),
  open: (id, exe, opts) => editors.open(id, exe, opts),
});

const badEditor = () => new AppError("invalid", "badEditor", "Unknown editor.");
const notAPickedFile = () => new AppError("forbidden", "notAPickedFile", "Choose a file first.");
const editorNotFound = () => new AppError("invalid", "editorNotFound", "The editor was not found. Choose its program in Settings.");
const IDS = Object.keys(EDITOR_NAMES) as EditorId[];

function editorOf(v: unknown): EditorId {
  if (typeof v !== "string" || !Object.hasOwn(EDITOR_NAMES, v)) throw badEditor();
  return v as EditorId;
}

export interface EditorInfo {
  id: EditorId;
  name: string;
  path: string | null;
  custom: boolean;
}

function overrides(d: EditorDeps): Partial<Record<EditorId, string>> {
  const out: Partial<Record<EditorId, string>> = {};
  for (const row of d.db.all<{ id: string; path: string }>("select id, path from editors")) {
    if (row.path && IDS.includes(row.id as EditorId)) out[row.id as EditorId] = row.path;
  }
  return out;
}

export async function listEditors(d: EditorDeps): Promise<EditorInfo[]> {
  const set = overrides(d);
  return Promise.all(IDS.map(async (id) => ({ id, name: EDITOR_NAMES[id], path: set[id] ?? (await d.find(id)), custom: set[id] !== undefined })));
}

export async function pickEditor(d: EditorDeps, editor: unknown, path: unknown): Promise<EditorInfo[]> {
  const id = editorOf(editor);
  if (typeof path !== "string" || !d.dialog.takeOpened(path)) throw notAPickedFile();
  if ((d.platform ?? process.platform) === "win32" && !/\.exe$/i.test(path)) {
    throw new AppError("invalid", "editorNotExe", "The editor program must be an existing .exe file.");
  }
  d.db.run("insert into editors (id, path) values (?, ?) on conflict(id) do update set path = excluded.path", [id, path]);
  return listEditors(d);
}

export async function resetEditor(d: EditorDeps, editor: unknown): Promise<EditorInfo[]> {
  d.db.run("delete from editors where id = ?", [editorOf(editor)]);
  return listEditors(d);
}

export async function openEditor(d: EditorDeps, i: { editor: unknown; root: string; path?: string; line?: number }): Promise<{ ok: true }> {
  const id = editorOf(i.editor);
  if (i.line !== undefined && (!Number.isInteger(i.line) || i.line < 1)) throw badRequest();
  const fs = fsHolder.get();
  const folder = (await fs.locate(i.root, "", { mustExist: true })).real;
  let file: string | undefined;
  if (i.path) {
    const real = (await fs.locate(i.root, i.path, { mustExist: true, readOut: true })).real;
    if (!(await stat(real)).isDirectory()) file = real;
  }
  const exe = overrides(d)[id] ?? (await d.find(id));
  if (!exe) throw editorNotFound();
  try {
    d.open(id, exe, { folder, file, line: file ? i.line : undefined });
  } catch (err) {
    if (err instanceof PlatformError) throw new AppError("invalid", err.code, err.message, err.detail);
    throw err;
  }
  return { ok: true };
}

const loose = z.looseObject({});
const editor = z.string().max(50);

export const editorsListRoute = route({ id: "files.editors.list", input: z.strictObject({}), output: z.array(loose) });
export const editorsPickRoute = route({
  id: "files.editors.pick",
  input: z.strictObject({ editor, path: z.string().max(4096) }),
  output: z.array(loose),
});
export const editorsResetRoute = route({ id: "files.editors.reset", input: z.strictObject({ editor }), output: z.array(loose) });
export const editorsOpenRoute = route({
  id: "files.editors.open",
  input: z.strictObject({
    editor,
    root: z.string().min(1).max(200),
    path: z.string().max(4096).optional(),
    line: z.number().int().min(1).optional(),
  }),
  output: loose,
});

export const editorRoutes: RouteImpl[] = [
  { def: editorsListRoute, handler: () => listEditors(editorDeps.get()) },
  { def: editorsPickRoute, handler: (i: { editor: string; path: string }) => pickEditor(editorDeps.get(), i.editor, i.path) },
  { def: editorsResetRoute, handler: (i: { editor: string }) => resetEditor(editorDeps.get(), i.editor) },
  {
    def: editorsOpenRoute,
    handler: (i: { editor: string; root: string; path?: string; line?: number }) => openEditor(editorDeps.get(), i),
  },
];
