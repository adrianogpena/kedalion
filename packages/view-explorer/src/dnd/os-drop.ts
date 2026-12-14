/** What an OS drop holds (explorer.md L156). */

/** `rel` starts with the name of the dropped entry itself. */
export interface DroppedFile {
  rel: string[];
  file: File;
}
/** Every file below a dropped entry, and the folders with nothing in them. */
export interface DroppedTree {
  files: DroppedFile[];
  emptyDirs: string[][];
}

/** Call before the first await: the browser empties `items` after the event. */
export function entriesOf(data: DataTransfer): FileSystemEntry[] {
  return [...data.items].flatMap((item) => (item.kind === "file" && item.webkitGetAsEntry()) || []);
}

const readFile = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

/** `readEntries` answers in batches (100 in Chromium) until an empty one. */
async function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

export async function walkEntry(entry: FileSystemEntry, parent: string[] = [], out: DroppedTree = { files: [], emptyDirs: [] }): Promise<DroppedTree> {
  const rel = [...parent, entry.name];
  if (entry.isFile) out.files.push({ rel, file: await readFile(entry as FileSystemFileEntry) });
  else {
    const children = await readAll(entry as FileSystemDirectoryEntry);
    if (!children.length) out.emptyDirs.push(rel);
    for (const child of children) await walkEntry(child, rel, out);
  }
  return out;
}

/** `wanted`, or the first free `name copy.ext`, `name copy 2.ext`, ... like the server's copy; `taken` holds folded names. */
export function freeName(wanted: string, isDir: boolean, taken: ReadonlySet<string>, fold: (name: string) => string = (n) => n): string {
  const dot = wanted.lastIndexOf(".");
  const ext = isDir || dot <= 0 ? "" : wanted.slice(dot);
  const stem = ext ? wanted.slice(0, dot) : wanted;
  let name = wanted;
  for (let n = 1; taken.has(fold(name)); n++) name = `${stem} copy${n > 1 ? ` ${n}` : ""}${ext}`;
  return name;
}
