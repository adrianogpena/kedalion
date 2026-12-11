// g13: the settings.json key map (import.md L74-112). Pure: no file access.
import type { Counts } from "./types";

export const DROP = Symbol("drop");
export const DEFAULT_PORT = 27610;

export interface MapEnv {
  /** Dotted keys the strict schema defines. */
  keys: Set<string>;
  /** The user's home folder (`~` in `terminal.defaultCwd`). */
  userHome: string;
  /** Report line: path is the old path, never a value. */
  drop(path: string, message: string): void;
  set(key: string, value: unknown): void;
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const SHELLS = ["auto", "powershell", "pwsh", "cmd", "git-bash", "wsl", "bash", "zsh", "fish", "sh"];
const START_SCREENS = ["dashboard", "explorer", "agents", "browser"];
const PROFILE_KEYS = new Set(["id", "name", "shell", "command", "args", "env", "cwd", "icon", "hidden", "shellIntegration"]);
const MAX_PROFILES = 50;

/** Dropped at the top level, nothing reported (import.md "Dropped"). */
const TOP_DROPPED = new Set([
  "autostart",
  "closeToTray",
  "rememberSettingsPage",
  "updateFolder",
  "paletteDark",
  "paletteLight",
  "language",
  "layouts",
  "icons",
  "navIcons",
  "tabsLayout",
  "terminalLayout",
  "gridLayout",
  "gitView",
  "logs",
  "navCollapsed",
  "dashboardLayouts",
  "dashboardPresets",
  "connections",
]);

const TERMINAL_SAME = ["fontSize", "cursorStyle", "cursorBlink", "copyOnSelect", "rightClickPaste", "ligatures", "scrollbar", "scrollback", "shellPaths", "shellIntegration"];
const TERMINAL_DROPPED = new Set([
  "schemes",
  "triggers",
  "commandDecorations",
  "detectResults",
  "pathLinks",
  "notifyAfter",
  "earlierOutput",
  "prompt",
  "promptStyle",
  "theme",
  "restoreTabs",
  "fontFamily",
  "lineHeight",
  "letterSpacing",
  "fontWeight",
  "fontWeightBold",
  "minimumContrastRatio",
  "gpuAcceleration",
  "padding",
  "dimUnfocused",
  "wordSeparators",
  "scrollSensitivity",
  "fastScrollSensitivity",
  "altIsMeta",
  "pasteWarning",
  "pasteLargeSize",
  "trimCopy",
  "bellStyle",
  "tabTitle",
  "onExit",
  "confirmCloseRunning",
]);
const AGENTS_DROPPED = new Set(["restoreSessions", "resumeOnSelect", "rightSidebarOpen", "rightSidebarPerProject", "taskSkill", "maxSessionsOnSummary"]);

/** `{a,b}` braces expanded into several entries (the glob grammar has none). */
export function expandBraces(s: string): string[] {
  const m = /\{([^{}]*,[^{}]*)\}/.exec(s);
  if (!m) return [s];
  const head = s.slice(0, m.index);
  const tail = s.slice(m.index + m[0].length);
  return (m[1] ?? "").split(",").flatMap((p) => expandBraces(head + p + tail));
}

const THEMES: Record<string, string> = { light: "paper", dark: "dusk", system: "auto" };

const FIX: Record<string, (v: unknown) => unknown> = {
  "general.port": (v) => (typeof v !== "number" || !Number.isFinite(v) ? DROP : Number.isInteger(v) && v >= 1024 && v <= 65535 ? v : DEFAULT_PORT),
  "appearance.depth": (v) => (typeof v === "string" && Object.hasOwn(THEMES, v) ? THEMES[v] : DROP),
  "appearance.zoom": (v) => (typeof v === "number" && Number.isFinite(v) ? Math.min(3, Math.max(0.5, v)) : DROP),
  "general.startScreen": (v) => (typeof v !== "string" ? DROP : START_SCREENS.includes(v) ? v : "dashboard"),
  "appearance.reduceMotion": (v) => (v === true ? "on" : v === false ? "auto" : typeof v === "string" ? v : DROP),
  "explorer.markdown.defaultMode": (v) => (v === "source" ? "source" : "rich"),
  "explorer.exclude": (v) => (Array.isArray(v) ? [...new Set(v.flatMap((e) => (typeof e === "string" ? expandBraces(e) : [e])))] : v),
};

interface GroupOpts {
  /** New key = `prefix.<rename ?? key>`. */
  prefix?: string;
  rename?: Record<string, string>;
  /** Explicit new key per old key (wins over `prefix`). */
  map?: Record<string, string>;
  silent?: string[];
  /** Keys not named are dropped without a report line. */
  silentRest?: boolean;
}

/** Maps a stored settings.json value to config keys. Returns what was read, written and skipped. */
export function mapSettings(old: Record<string, unknown>, env: MapEnv): Counts {
  const st: Counts = { read: 0, written: 0, skipped: 0 };
  const skip = (path: string, message?: string) => {
    st.read++;
    st.skipped++;
    if (message) env.drop(`settings.json:${path}`, message);
  };

  const place = (key: string, v: unknown, oldPath: string): void => {
    if (env.keys.has(key)) {
      st.read++;
      const val = FIX[key] ? FIX[key](v) : v;
      if (val === DROP) {
        st.skipped++;
        env.drop(`settings.json:${oldPath}`, "invalid value");
        return;
      }
      env.set(key, val);
      st.written++;
      return;
    }
    if (isObj(v) && Object.keys(v).length) {
      for (const [k, vv] of Object.entries(v)) place(`${key}.${k}`, vv, `${oldPath}.${k}`);
      return;
    }
    skip(oldPath, "not a setting");
  };

  const group = (obj: Record<string, unknown>, oldPrefix: string, o: GroupOpts): void => {
    for (const [k, v] of Object.entries(obj)) {
      const path = `${oldPrefix}.${k}`;
      if (o.silent?.includes(k)) skip(path);
      else if (o.map && Object.hasOwn(o.map, k)) place(o.map[k] as string, v, path);
      else if (o.prefix) place(`${o.prefix}.${o.rename?.[k] ?? k}`, v, path);
      else if (o.silentRest) skip(path);
      else skip(path, "not a setting");
    }
  };

  const terminal = (t: Record<string, unknown>): void => {
    const profileIds: string[] = [];
    if (Array.isArray(t.profiles)) {
      const kept: Record<string, unknown>[] = [];
      t.profiles.forEach((p, i) => {
        if (!isObj(p)) return skip(`terminal.profiles.${i}`, "not a profile");
        if (p.id === "kedalion") return skip(`terminal.profiles.${i}`);
        kept.push(Object.fromEntries(Object.entries(p).filter(([k]) => PROFILE_KEYS.has(k))));
      });
      if (kept.length > MAX_PROFILES) skip("terminal.profiles", `more than ${MAX_PROFILES} entries, the rest dropped`);
      const list = kept.slice(0, MAX_PROFILES);
      for (const p of list) if (typeof p.id === "string") profileIds.push(p.id);
      place("terminal.profiles", list, "terminal.profiles");
    } else if (t.profiles !== undefined) skip("terminal.profiles", "not a setting");

    if (typeof t.defaultProfile === "string" || typeof t.shell === "string") {
      const dp = t.defaultProfile;
      let chosen = "auto";
      if (typeof dp === "string" && dp === "kedalion") chosen = "auto";
      else if (typeof dp === "string" && (profileIds.includes(dp) || SHELLS.includes(dp))) chosen = dp;
      else if (typeof t.shell === "string" && SHELLS.includes(t.shell)) chosen = t.shell;
      place("terminal.defaultProfile", chosen, "terminal.defaultProfile");
    }
    if (typeof t.defaultCwd === "string") {
      const c = t.defaultCwd;
      const cwd = c === "~" ? "" : c.startsWith("~/") || c.startsWith("~\\") ? `${env.userHome.replace(/[\\/]+$/, "")}/${c.slice(2)}` : c;
      place("terminal.cwd", cwd, "terminal.defaultCwd");
    }
    for (const [k, v] of Object.entries(t)) {
      if (k === "profiles" || k === "defaultProfile" || k === "shell" || k === "defaultCwd") continue;
      if (TERMINAL_SAME.includes(k)) place(`terminal.${k}`, v, `terminal.${k}`);
      else if (TERMINAL_DROPPED.has(k)) skip(`terminal.${k}`);
      else skip(`terminal.${k}`, "not a setting");
    }
  };

  const agents = (a: Record<string, unknown>): void => {
    const usage = (k: string, v: unknown, path: string) => {
      if (k === "position" || k === "use24HourClock" || /^show[A-Z]/.test(k)) return skip(path);
      place(`usage.${k.replace(/\.(warn|crit)At$/, ".$1")}`, v, path);
    };
    for (const [k, v] of Object.entries(a)) {
      const path = `agents.${k}`;
      if (AGENTS_DROPPED.has(k)) skip(path);
      else if (k.startsWith("usage.")) usage(k.slice(6), v, path);
      else if (k === "usage" && isObj(v)) for (const [kk, vv] of Object.entries(v)) usage(kk, vv, `${path}.${kk}`);
      else place(`agents.${k}`, v, path);
    }
  };

  const groups: Record<string, (obj: Record<string, unknown>) => void> = {
    general: (o) => group(o, "general", { map: { startScreen: "general.startScreen", browser: "general.browser", confirmCloseDirty: "explorer.confirmCloseDirty" }, silent: ["toastDuration"] }),
    links: (o) => group(o, "links", { map: { openIn: "links.openIn", scopes: "links.scopes" } }),
    keyboard: (o) => group(o, "keyboard", { map: { chordTimeout: "keyboard.chordTimeout" } }),
    appearance: (o) =>
      group(o, "appearance", {
        map: { reduceMotion: "appearance.reduceMotion", editorFontSize: "editor.fontSize" },
        silent: ["editorFontFamily", "editorLineHeight", "editorLigatures", "appIcon", "uiFontFamily"],
      }),
    editor: (o) => group(o, "editor", { prefix: "editor" }),
    files: (o) => group(o, "files", { prefix: "explorer", rename: { markdownToc: "markdown.toc" }, silent: ["wrapLines"] }),
    markdown: (o) => group(o, "markdown", { prefix: "explorer.markdown", silent: ["zoom", "headingLinks", "lineNumbers", "lineBreaks"] }),
    git: (o) => group(o, "git", { map: { diffMode: "explorer.diffMode", explorerDecorations: "explorer.gitDecorations" } }),
    window: (o) => group(o, "window", { map: { sidebarSide: "explorer.sidebarSide" }, silent: ["statusBar", "tabSizing", "tabCloseButton", "tabIcons"] }),
    explorer: (o) => group(o, "explorer", { silent: ["sizes", "collapsed", "expanded", "trees", "treeSizes", "sqlSizes", "connections", "tabs"] }),
    workbench: (o) =>
      group(o, "workbench", {
        map: {
          maxRows: "data.sql.maxRows",
          copyFormat: "data.sql.copyFormat",
          confirmDestructive: "data.sql.confirmDestructive",
          queryTimeout: "data.sql.queryTimeout",
          results: "data.sql.results",
          format: "data.sql.format",
        },
        silentRest: true,
      }),
    rest: (o) => group(o, "rest", { map: { environment: "explorer.curlEnvironment" }, silentRest: true }),
    terminal,
    agents,
    browser: (o) => group(o, "browser", { prefix: "browser" }),
  };

  for (const [k, v] of Object.entries(old)) {
    if (k === "port") place("general.port", v, k);
    else if (k === "theme") place("appearance.depth", v, k);
    else if (k === "zoom") place("appearance.zoom", v, k);
    else if (k === "fileAssociations") place("explorer.fileAssociations", v, k);
    else if (k === "keybindings") {
      if (!isObj(v)) {
        skip(k, "invalid value");
        continue;
      }
      const kept: Record<string, string[]> = {};
      for (const [id, keys] of Object.entries(v)) {
        if (Array.isArray(keys) && keys.every((x) => typeof x === "string")) kept[id] = keys as string[];
        else skip(`${k}.${id}`, "invalid value");
      }
      place("keybindings", kept, k);
    } else if (TOP_DROPPED.has(k)) skip(k);
    else if (Object.hasOwn(groups, k) && isObj(v)) (groups[k] as (o: Record<string, unknown>) => void)(v);
    else skip(k, "not a setting");
  }
  return st;
}
