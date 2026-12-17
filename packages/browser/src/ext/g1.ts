// g1: errors, migration, stores, settings. Spec: browser.md L245-253 (§ readOnlyHint and error codes: kinds), L336-348 (§ Stores),
// L349-369 (§ Settings, `browser.*` rows only; integrations rows are g14), L164-177 (§ Steps log: the browser_step table only);
// lifecycle.md L53, L87 (browser_step deletion).
import { AppError, setting, settingsGroup, type ErrorKind, type GroupShape } from "@kedalion/contract";
import type { Db, Migration } from "@kedalion/core";
import { z } from "zod";
import { resolveKey, type SiteProfile } from "../knowledge/sites";
import { BROWSER_TABLES, type BrowserConfig, type BrowserErrorCode } from "../types";

export interface TargetDef {
  text?: string;
  selector?: string;
  label?: string;
}
export interface KnowledgeRow {
  origin: string;
  name: string;
  text: string;
  updatedAt: number;
}
export interface KnowledgeStore {
  get(origin: string, name: string): KnowledgeRow | undefined;
  list(origin?: string): KnowledgeRow[];
  put(origin: string, name: string, text: string): void;
  remove(origin: string, name: string): boolean;
  countFor(origin: string): number;
  count(): number;
}
export interface BrowserStores {
  favorites: { get(): string[]; set(urls: string[]): void };
  targets: {
    get(origin: string, name: string): (TargetDef & { origin: string; name: string }) | undefined;
    list(origin?: string): (TargetDef & { origin: string; name: string })[];
    set(origin: string, name: string, def: TargetDef): void;
    remove(origin: string, name: string): boolean;
  };
  notes: KnowledgeStore;
  /** `text` holds the JSON of the extractor fields. */
  extractors: KnowledgeStore;
  /** Moves the notes, targets and extractors saved under `origin` to the key of a profile; a name already there wins. Returns the rows moved. */
  adopt(origin: string, key: string): number;
}

export const FAVORITES_MAX = 500;
export const NOTE_TEXT_MAX = 500;
export const NOTES_PER_ORIGIN = 20;
export const NOTES_TOTAL = 1000;
export const EXTRACTORS_PER_ORIGIN = 20;
export const EXTRACTORS_TOTAL = 200;
export const KNOWLEDGE_SITES_MAX = 50;
export const PROFILES_MAX = 20;

const KIND: Record<BrowserErrorCode, ErrorKind> = {
  no_tab: "notfound",
  unknown_tab: "notfound",
  not_found: "notfound",
  not_owner: "forbidden",
  login_required: "forbidden",
  timeout: "internal",
  nav_failed: "internal",
  browser_unavailable: "internal",
  tabs_pinned: "invalid",
  paused: "invalid",
  dialog_open: "invalid",
  ambiguous: "invalid",
  not_actionable: "invalid",
  invalid_args: "invalid",
  invalid_url: "invalid",
  exists: "invalid",
};

/** AppError with the kind of the code (notfound / forbidden / internal / invalid). */
export function browserError(code: BrowserErrorCode, message: string): AppError {
  return new AppError(KIND[code] ?? "invalid", code, message);
}

/** Migration 1 of owner "browser": the five tables of BROWSER_TABLES. */
export function browserMigrations(): Migration[] {
  return [
    {
      owner: "browser",
      up(db) {
        db.exec(`
          create table if not exists browser_favorite (
            position integer primary key, url text not null
          );
          create table if not exists browser_target (
            origin text not null, name text not null, text text, selector text, label text,
            primary key (origin, name)
          );
          create table if not exists browser_note (
            origin text not null, name text not null, text text not null, updated_at integer not null,
            primary key (origin, name)
          );
          create table if not exists browser_extractor (
            origin text not null, name text not null, fields text not null, updated_at integer not null,
            primary key (origin, name)
          );
          create table if not exists browser_step (
            id integer primary key autoincrement,
            tool_call_id text,
            caller text not null,
            tool text not null,
            args text not null,
            result text not null,
            at integer not null
          );
          create index if not exists browser_step_caller on browser_step (caller, id);
        `);
      },
    },
  ];
}

/** Tables the migration creates, for tests and the importer. */
export const browserTables = BROWSER_TABLES;

interface TargetRow {
  origin: string;
  name: string;
  text: string | null;
  selector: string | null;
  label: string | null;
}

function targetOf(r: TargetRow): TargetDef & { origin: string; name: string } {
  const t: TargetDef & { origin: string; name: string } = { origin: r.origin, name: r.name };
  if (r.text) t.text = r.text;
  if (r.selector) t.selector = r.selector;
  if (r.label) t.label = r.label;
  return t;
}

function knowledgeStore(db: Db, table: "browser_note" | "browser_extractor", column: "text" | "fields"): KnowledgeStore {
  interface Row {
    origin: string;
    name: string;
    v: string;
    updated_at: number;
  }
  const map = (r: Row): KnowledgeRow => ({ origin: r.origin, name: r.name, text: r.v, updatedAt: r.updated_at });
  const cols = `origin, name, ${column} as v, updated_at`;
  return {
    get(origin, name) {
      const r = db.get<Row>(`select ${cols} from ${table} where origin = ? and name = ?`, [origin, name]);
      return r ? map(r) : undefined;
    },
    list(origin) {
      const rows =
        origin === undefined
          ? db.all<Row>(`select ${cols} from ${table} order by origin, name`)
          : db.all<Row>(`select ${cols} from ${table} where origin = ? order by name`, [origin]);
      return rows.map(map);
    },
    put(origin, name, text) {
      db.run(
        `insert into ${table} (origin, name, ${column}, updated_at) values (?, ?, ?, ?)
         on conflict (origin, name) do update set ${column} = excluded.${column}, updated_at = excluded.updated_at`,
        [origin, name, text, Date.now()],
      );
    },
    remove(origin, name) {
      return db.run(`delete from ${table} where origin = ? and name = ?`, [origin, name]).changes > 0;
    },
    countFor(origin) {
      return db.get<{ n: number }>(`select count(*) as n from ${table} where origin = ?`, [origin])?.n ?? 0;
    },
    count() {
      return db.get<{ n: number }>(`select count(*) as n from ${table}`)?.n ?? 0;
    },
  };
}

/** Stores whose origin arguments may be a page URL or a bare origin: both resolve to the key of the profile the URL belongs to, else the origin. */
export function createBrowserStores(db: Db, profiles: () => readonly SiteProfile[] = () => []): BrowserStores {
  const raw = createRawStores(db);
  const key = (o: string): string => resolveKey(profiles(), o);
  const opt = (o: string | undefined): string | undefined => (o === undefined ? undefined : key(o));
  const knowledge = (s: KnowledgeStore): KnowledgeStore => ({
    get: (o, n) => s.get(key(o), n),
    list: (o) => s.list(opt(o)),
    put: (o, n, t) => s.put(key(o), n, t),
    remove: (o, n) => s.remove(key(o), n),
    countFor: (o) => s.countFor(key(o)),
    count: () => s.count(),
  });
  return {
    favorites: raw.favorites,
    targets: {
      get: (o, n) => raw.targets.get(key(o), n),
      list: (o) => raw.targets.list(opt(o)),
      set: (o, n, d) => raw.targets.set(key(o), n, d),
      remove: (o, n) => raw.targets.remove(key(o), n),
    },
    notes: knowledge(raw.notes),
    extractors: knowledge(raw.extractors),
    adopt(origin, to) {
      if (origin === to) return 0;
      return db.transaction(() => {
        let n = 0;
        for (const t of ["browser_note", "browser_extractor", "browser_target"]) {
          n += db.run(`update or ignore ${t} set origin = ? where origin = ?`, [to, origin]).changes;
          db.run(`delete from ${t} where origin = ?`, [origin]);
        }
        return n;
      });
    },
  };
}

function createRawStores(db: Db): BrowserStores {
  return {
    adopt: () => 0,
    favorites: {
      get() {
        return db.all<{ url: string }>("select url from browser_favorite order by position").map((r) => r.url);
      },
      set(urls) {
        if (urls.length > FAVORITES_MAX) {
          throw browserError("invalid_args", `At most ${FAVORITES_MAX} favorites are allowed.`);
        }
        db.transaction(() => {
          db.run("delete from browser_favorite");
          urls.forEach((url, i) => db.run("insert into browser_favorite (position, url) values (?, ?)", [i, url]));
        });
      },
    },
    targets: {
      get(origin, name) {
        const r = db.get<TargetRow>(
          "select origin, name, text, selector, label from browser_target where origin = ? and name = ?",
          [origin, name],
        );
        return r ? targetOf(r) : undefined;
      },
      list(origin) {
        const rows =
          origin === undefined
            ? db.all<TargetRow>("select origin, name, text, selector, label from browser_target order by origin, name")
            : db.all<TargetRow>(
                "select origin, name, text, selector, label from browser_target where origin = ? order by name",
                [origin],
              );
        return rows.map(targetOf);
      },
      set(origin, name, def) {
        const text = def.text || null;
        const selector = def.selector || null;
        const label = def.label || null;
        if (!text && !selector && !label) {
          throw browserError("invalid_args", "A target needs at least one of text, selector or label.");
        }
        db.run(
          `insert into browser_target (origin, name, text, selector, label) values (?, ?, ?, ?, ?)
           on conflict (origin, name) do update set text = excluded.text, selector = excluded.selector, label = excluded.label`,
          [origin, name, text, selector, label],
        );
      },
      remove(origin, name) {
        return db.run("delete from browser_target where origin = ? and name = ?", [origin, name]).changes > 0;
      },
    },
    notes: knowledgeStore(db, "browser_note", "text"),
    extractors: knowledgeStore(db, "browser_extractor", "fields"),
  };
}

const DEFAULTS: BrowserConfig = {
  maxTabs: 6,
  executable: "",
  home: "about:blank",
  hideAutomation: true,
  ignoreLocalCertErrors: false,
  agentTools: true,
  knowledgeSites: [],
  profiles: [],
  searchUrl: "https://duckduckgo.com/?q=",
};

const isHttpUrl = (s: string) => /^https?:\/\/\S+$/i.test(s);

/** `{ browser: settingsGroup("browser", {...}) }`; returned value goes into ModuleDef.settings. */
export function browserSettings(): GroupShape {
  return {
    browser: settingsGroup("browser", {
      maxTabs: setting(z.number().int().min(1).max(50), {
        label: "Maximum tabs (user tabs count; each session also gets one tab beyond it)",
        default: DEFAULTS.maxTabs,
      }),
      executable: setting(z.string(), {
        label: "Browser executable (empty = auto)",
        default: DEFAULTS.executable,
        needsRestart: true,
      }),
      home: setting(z.string(), { label: "Home page", default: DEFAULTS.home }),
      hideAutomation: setting(z.boolean(), {
        label: "Hide automation signs",
        default: DEFAULTS.hideAutomation,
        needsRestart: true,
      }),
      ignoreLocalCertErrors: setting(z.boolean(), {
        label: "Ignore certificate errors on local addresses",
        default: DEFAULTS.ignoreLocalCertErrors,
      }),
      agentTools: setting(z.boolean(), { label: "Agent tools", default: DEFAULTS.agentTools }),
      searchUrl: setting(z.string().refine(isHttpUrl, "Must be an http(s) URL"), {
        label: "Search URL template",
        default: DEFAULTS.searchUrl,
      }),
      knowledgeSites: setting(z.array(z.string().min(1)).max(KNOWLEDGE_SITES_MAX), {
        label: "Sites where notes, targets and extractors may be saved",
        default: DEFAULTS.knowledgeSites,
      }),
      profiles: setting(z.array(z.string().min(1)).max(PROFILES_MAX), {
        label: "Site profiles",
        default: DEFAULTS.profiles,
      }),
    }),
  };
}

/** Reads the `browser.*` values from a config snapshot (`config.browser.<key>`), defaults applied. */
export function readBrowserConfig(config: Record<string, unknown>): BrowserConfig {
  const raw = config?.browser;
  const g = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const maxTabs =
    typeof g.maxTabs === "number" && Number.isInteger(g.maxTabs) && g.maxTabs >= 1 && g.maxTabs <= 50
      ? g.maxTabs
      : DEFAULTS.maxTabs;
  const home = typeof g.home === "string" && g.home.trim() ? g.home.trim() : DEFAULTS.home;
  const sites =
    Array.isArray(g.knowledgeSites) && g.knowledgeSites.every((s) => typeof s === "string" && s.length > 0)
      ? (g.knowledgeSites as string[]).slice(0, KNOWLEDGE_SITES_MAX)
      : [];
  return {
    maxTabs,
    executable: typeof g.executable === "string" ? g.executable : DEFAULTS.executable,
    home,
    hideAutomation: bool(g.hideAutomation, DEFAULTS.hideAutomation),
    ignoreLocalCertErrors: bool(g.ignoreLocalCertErrors, DEFAULTS.ignoreLocalCertErrors),
    agentTools: bool(g.agentTools, DEFAULTS.agentTools),
    knowledgeSites: sites,
    profiles:
      Array.isArray(g.profiles) && g.profiles.every((l) => typeof l === "string")
        ? (g.profiles as string[]).slice(0, PROFILES_MAX)
        : [],
    searchUrl: typeof g.searchUrl === "string" && isHttpUrl(g.searchUrl) ? g.searchUrl : DEFAULTS.searchUrl,
  };
}
