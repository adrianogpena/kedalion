import { dirname, extname } from "node:path";
import { PlatformError } from "./vault";

export type Launcher = (argv: string[], windowsVerbatimArguments?: boolean) => void;

/** Starts `argv` detached. Not hidden: windowsHide starts explorer.exe with SW_HIDE and its window never appears. */
export const launchDetached: Launcher = (argv, windowsVerbatimArguments = false) => {
  Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], windowsHide: false, windowsVerbatimArguments }).unref();
};

// Extensions whose default app shows the file. An allowlist: a denylist misses every script type
// another tool registers. svg and html run script in a browser; macro formats are left out too.
export const OPENABLE_EXTENSIONS: readonly string[] = (
  "txt md markdown log csv tsv json xml yaml yml toml ini sql " +
  "pdf docx xlsx pptx odt ods odp " +
  "png jpg jpeg gif webp bmp ico avif tif tiff " +
  "mp3 wav ogg flac m4a mp4 webm mov mkv avi " +
  "zip"
)
  .split(" ")
  .map((e) => `.${e}`);

const OPENABLE = new Set(OPENABLE_EXTENSIONS);

/** True when `path` is a type `openWithDefault` may open. */
export function isOpenable(path: string): boolean {
  return OPENABLE.has(extname(path).toLowerCase());
}

/** Windows quotes the path verbatim: explorer.exe splits an unquoted command line at commas. */
export function openArgv(path: string, platform: NodeJS.Platform = process.platform): { argv: string[]; verbatim: boolean } {
  if (platform === "win32") return { argv: ["explorer.exe", `"${path}"`], verbatim: true };
  return { argv: [platform === "darwin" ? "open" : "xdg-open", path], verbatim: false };
}

export function revealArgv(path: string, platform: NodeJS.Platform = process.platform): { argv: string[]; verbatim: boolean } {
  if (platform === "win32") return { argv: ["explorer.exe", `/select,"${path}"`], verbatim: true };
  if (platform === "darwin") return { argv: ["open", "-R", path], verbatim: false };
  return { argv: ["xdg-open", dirname(path)], verbatim: false };
}

export interface OpenDeps {
  platform?: NodeJS.Platform;
  launch?: Launcher;
}

/** Opens the absolute `path` with the OS default app; `openRefused` unless its extension is allowlisted. */
export function openWithDefault(path: string, deps: OpenDeps = {}): void {
  if (!isOpenable(path)) throw new PlatformError("openRefused", "This file type is not opened from the app.", path);
  const { argv, verbatim } = openArgv(path, deps.platform);
  (deps.launch ?? launchDetached)(argv, verbatim);
}

/** Shows the absolute `path` selected in the OS file manager (Linux: opens its folder). */
export function revealInFolder(path: string, deps: OpenDeps = {}): void {
  const { argv, verbatim } = revealArgv(path, deps.platform);
  (deps.launch ?? launchDetached)(argv, verbatim);
}
