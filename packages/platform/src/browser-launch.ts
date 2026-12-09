import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { type Launcher, launchDetached } from "./open";
import { PlatformError } from "./vault";
import { which as defaultWhich } from "./which";

export interface BrowserDeps {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  which?: (cmd: string) => string | null;
  /** Custom executables must pass the command-approval check; without it none is accepted. */
  approved?: (exe: string) => boolean;
  launch?: Launcher;
}

export const NAMED_BROWSERS = ["edge", "chrome", "firefox"] as const;
export type NamedBrowser = (typeof NAMED_BROWSERS)[number];

const WINDOWS_ROOTS = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"];
const NAMED_WINDOWS: Record<NamedBrowser, string[]> = {
  edge: ["Microsoft\\Edge\\Application\\msedge.exe"],
  chrome: ["Google\\Chrome\\Application\\chrome.exe"],
  firefox: ["Mozilla Firefox\\firefox.exe", "Microsoft\\WindowsApps\\firefox.exe"],
};
const NAMED_MAC: Record<NamedBrowser, string> = {
  edge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  firefox: "/Applications/Firefox.app/Contents/MacOS/firefox",
};
const NAMED_LINUX: Record<NamedBrowser, string[]> = {
  edge: ["microsoft-edge"],
  chrome: ["google-chrome", "chromium", "chromium-browser"],
  firefox: ["firefox"],
};
const CDP_MAC = [
  NAMED_MAC.edge,
  NAMED_MAC.chrome,
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const CDP_LINUX = ["microsoft-edge", "google-chrome", "chromium", "chromium-browser"];

function lookupNamed(name: NamedBrowser, deps: BrowserDeps): string | null {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  if (platform === "win32") {
    const env = deps.env ?? process.env;
    for (const rel of NAMED_WINDOWS[name]) {
      for (const root of WINDOWS_ROOTS) {
        const dir = env[root];
        if (!dir) continue;
        const path = win32.join(dir, rel);
        if (exists(path)) return path;
      }
    }
    return null;
  }
  if (platform === "darwin") return exists(NAMED_MAC[name]) ? NAMED_MAC[name] : null;
  const which = deps.which ?? ((cmd: string) => defaultWhich(cmd));
  for (const cmd of NAMED_LINUX[name]) {
    const path = which(cmd);
    if (path) return path;
  }
  return null;
}

/**
 * Executable for a `general.browser` value: edge, chrome or firefox are looked up in the usual install
 * places; any other text must be an existing, approved, absolute `.exe`. Null for a blank value or a
 * browser that is not found (the caller then uses the system default).
 */
export function resolveBrowser(spec: string | undefined, deps: BrowserDeps = {}): string | null {
  const value = spec?.trim();
  if (!value) return null;
  const name = value.toLowerCase() as NamedBrowser;
  if (NAMED_BROWSERS.includes(name)) return lookupNamed(name, deps);
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  if (platform === "win32" && !(win32.isAbsolute(value) && /\.exe$/i.test(value))) return null;
  if (!(deps.approved?.(value) ?? false)) return null;
  return exists(value) ? value : null;
}

/** Argv that opens `url` in the system default browser. */
export function systemOpenArgv(url: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return [platform === "darwin" ? "open" : "xdg-open", url];
}

/** Argv for an external browser window; `PlatformError("urlRefused")` unless `url` is http or https. */
export function externalBrowserArgv(url: string, spec: string | undefined, deps: BrowserDeps = {}): string[] {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    protocol = "";
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new PlatformError("urlRefused", "Only http and https links are opened.", url);
  }
  const exe = resolveBrowser(spec, deps);
  return exe ? [exe, url] : systemOpenArgv(url, deps.platform);
}

/** Opens an http(s) URL in the chosen external browser, else the system default. */
export function openExternal(url: string, spec: string | undefined, deps: BrowserDeps = {}): void {
  (deps.launch ?? launchDetached)(externalBrowserArgv(url, spec, deps));
}

/**
 * The browser that drives CDP: an approved executable named by the Browser setting, else Edge, then
 * Chrome (Linux: microsoft-edge, google-chrome, chromium, chromium-browser; macOS app paths).
 * `argvBase` is the argv the caller extends with its own flags.
 */
export function findCdpBrowser(setting: string | undefined, deps: BrowserDeps = {}): { exe: string; argvBase: string[] } | null {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  const custom = setting?.trim();
  if (custom) {
    const exe = resolveBrowser(custom, deps);
    if (exe) return { exe, argvBase: [exe] };
  }
  let found: string | null = null;
  if (platform === "win32") found = lookupNamed("edge", deps) ?? lookupNamed("chrome", deps);
  else if (platform === "darwin") found = CDP_MAC.find((p) => exists(p)) ?? null;
  else {
    const which = deps.which ?? ((cmd: string) => defaultWhich(cmd));
    for (const cmd of CDP_LINUX) {
      const path = which(cmd);
      if (path) {
        found = path;
        break;
      }
    }
  }
  return found ? { exe: found, argvBase: [found] } : null;
}
