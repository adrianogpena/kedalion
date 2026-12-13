/** File kind and language by name (explorer.md L214-219). Files of g11: model/{kinds,table,env,notebook,har,save-text}.ts. */
import { languageOfContent, languageOfFile } from "../../../editor/src/languages";

export type FileKind =
  | "log" | "env" | "table" | "notebook" | "har" | "audio" | "video" | "font" | "hex" | "sqlite" | "image" | "svg" | "pdf" | "archive"
  | "markdown" | "json" | "html" | "code" | "text";
export interface Association {
  pattern: string;
  as: string;
}

/** app.log, and rotated ones: server.log.1, server.log.2026-10-08. */
const LOG_NAME = /\.log(\.[0-9][\w-]*)?$/i;

const words = (list: string) => new Set(list.split(" "));
const BY_EXTENSION: readonly (readonly [FileKind, ReadonlySet<string>])[] = [
  ["table", words("csv tsv")],
  ["notebook", words("ipynb")],
  ["har", words("har")],
  ["audio", words("mp3 wav flac ogg m4a aac opus")],
  ["video", words("mp4 m4v webm mov mkv avi")],
  ["font", words("ttf otf woff woff2")],
  ["hex", words("class exe dll so dylib bin msi o obj dat pyc")],
  ["sqlite", words("sqlite sqlite3 db db3")],
  ["image", words("png jpg jpeg gif webp ico")],
  ["svg", words("svg")],
  ["pdf", words("pdf")],
  ["archive", words("zip 7z rar tar gz tgz bz2 tbz2 xz txz lzma zst iso cab jar war whl nupkg apk docx xlsx pptx odt ods odp epub")],
];

const globs = new Map<string, RegExp>();
function globToRegExp(glob: string): RegExp {
  let test = globs.get(glob);
  if (!test) {
    const source = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    test = new RegExp(`^${source}$`, "i");
    globs.set(glob, test);
  }
  return test;
}

/** The name to judge a file by: its base name, or `file.<as>` when an association matches it; the first match wins. */
export function effectiveName(name: string, associations: readonly Association[] = []): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const rule = associations.find((a) => globToRegExp(a.pattern).test(base));
  return rule ? `file.${rule.as}` : base;
}

export function kindOf(name: string, associations?: readonly Association[]): FileKind {
  const effective = effectiveName(name, associations);
  const lower = effective.toLowerCase();
  if (LOG_NAME.test(lower)) return "log";
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")) return "env";
  const dot = lower.lastIndexOf(".");
  const extension = dot < 0 ? "" : lower.slice(dot + 1);
  const byExtension = BY_EXTENSION.find(([, extensions]) => extensions.has(extension));
  if (byExtension) return byExtension[0];
  const language = languageOfFile(effective);
  if (language === "markdown" || language === "json" || language === "html") return language;
  return language ? "code" : "text";
}

/** A language id of `@kedalion/editor`; `text` lets an unknown name use the shebang or modeline. */
export function languageFor(name: string, associations?: readonly Association[], text?: string): string | undefined {
  return languageOfContent(effectiveName(name, associations), text);
}

const PREVIEW_FIRST: ReadonlySet<FileKind> = new Set<FileKind>(["table", "notebook", "har", "svg"]);
const TOGGLE: ReadonlySet<FileKind> = new Set<FileKind>([...PREVIEW_FIRST, "json", "html", "env"]);

/** Whether a tab of this kind opens in preview. */
export const previewFirst = (kind: FileKind): boolean => PREVIEW_FIRST.has(kind);

/** Whether a tab of this kind has the edit/preview toggle. */
export const hasToggle = (kind: FileKind): boolean => TOGGLE.has(kind);
