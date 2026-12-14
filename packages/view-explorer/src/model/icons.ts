/** Icon ids of files and folders (explorer.md L154): by name, then extension; folders by name or content. */
import type { FsEntry } from "@kedalion/contract/explorer";

type Kind =
  | "text" | "code" | "json" | "markdown" | "table" | "image" | "media" | "pdf"
  | "archive" | "database" | "config" | "log" | "lock" | "git" | "node";

const words = (table: [Kind, string][]): Map<string, Kind> =>
  new Map(table.flatMap(([kind, list]) => list.split(" ").map((w): [string, Kind] => [w, kind])));

const BY_EXTENSION = words([
  ["database", "sql pls pkb pks db sqlite sqlite3"],
  ["json", "json jsonc"],
  ["markdown", "md markdown"],
  ["code", "curl http rest js mjs cjs ts tsx jsx java kt py go rs cs c cpp h html css scss sh bash ps1 bat cmd"],
  ["image", "png jpg jpeg gif webp bmp ico avif tif tiff svg"],
  ["pdf", "pdf"],
  ["media", "mp4 mkv mov avi webm wmv m4v mp3 wav flac ogg m4a aac opus"],
  ["text", "txt doc docx odt rtf"],
  ["lock", "lock pem key crt p12 jks"],
  ["table", "csv tsv xlsx xls ods"],
  ["archive", "zip jar war gz tgz 7z rar"],
  ["config", "yaml yml toml ini properties conf cfg xml"],
]);

const BY_NAME = words([
  ["node", "package.json .npmrc .nvmrc"],
  ["lock", "package-lock.json pnpm-lock.yaml yarn.lock bun.lock bun.lockb"],
  ["git", ".gitignore .gitattributes .gitmodules"],
  ["config", "dockerfile .editorconfig .env"],
]);

const BY_FOLDER = words([
  ["git", ".git"],
  ["node", "node_modules"],
  ["database", "sql db database migrations flyway liquibase"],
  ["code", "src lib bin scripts test tests __tests__ spec specs curl http requests rest api postman"],
  ["log", "log logs"],
  ["markdown", "doc docs"],
  ["config", "config conf settings .vscode .idea"],
  ["image", "img images assets icons"],
]);

const GENERATED = new Set(["node_modules", "dist", "build", "out", "target", "coverage", ".git", ".next", ".cache"]);
const LOG_NAME = /\.log(\.[0-9][\w-]*)?$/;

function kindOf(name: string): Kind | undefined {
  const lower = name.toLowerCase();
  const named = BY_NAME.get(lower);
  if (named) return named;
  if (LOG_NAME.test(lower)) return "log";
  if (lower.startsWith(".env.")) return "config";
  const dot = lower.lastIndexOf(".");
  return dot < 0 ? undefined : BY_EXTENSION.get(lower.slice(dot + 1));
}

export function fileIcon(name: string, kind?: FsEntry["kind"]): string {
  if (kind === "link") return "i-link";
  const found = kindOf(name);
  return found ? `i-file-${found}` : "i-file";
}

/** By name first, then by `childNames` (the child files) when there are at least two and all of one kind. */
export function folderIcon(name: string, childNames?: readonly string[]): string {
  let kind = BY_FOLDER.get(name.toLowerCase());
  if (!kind && childNames && childNames.length >= 2) {
    const first = kindOf(childNames[0]!);
    if (childNames.every((c) => kindOf(c) === first)) kind = first;
  }
  return kind ? `i-folder-${kind}` : "i-folder";
}

/** A build or tool folder, shown dimmed. */
export const isGenerated = (name: string): boolean => GENERATED.has(name.toLowerCase());
