// g14: projects, editors, file-dialog, window, popout-agents, dbConnections, environments, sql-history, rest-history.
// Spec: import.md L43-51 (those rows of Sources), L23-26 and L30 (ids, references, duplicate names); data.md "Stores and secrets".
import type { ImportContext, ImportSource } from "./types";

const HISTORY_CAP = 500;
const RECENTS_MAX = 10;

// Vault refs of the data module (data/src/store.ts:143-144), copied so the new records find their secrets:
//   export const passwordRef = (id: string) => `dbConnections:${id}:password`;
//   export const secretRef = (envId: string, name: string) => `environments:${envId}:${name}`;
const passwordRef = (id: string) => `dbConnections:${id}:password`;
const secretRef = (envId: string, name: string) => `environments:${envId}:${name}`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);

/** The records of a store file: `{version, items}`, `{projects}` or a bare array. */
function listOf(json: unknown, key = "items"): unknown[] {
  if (Array.isArray(json)) return json;
  if (isRecord(json) && Array.isArray(json[key])) return json[key] as unknown[];
  return [];
}

const slash = (p: string) => {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? s.toLowerCase() : s;
};

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

function projectsSource(): ImportSource {
  return {
    id: "projects.json",
    file: "projects.json",
    prepare(json, ctx) {
      const hidden = new Set(isRecord(json) && Array.isArray(json.hidden) ? json.hidden.filter((k): k is string => typeof k === "string").map(slash) : []);
      const existing = ctx.db.all<{ id: string; path: string }>("select id, path from projects");
      const byPath = new Map(existing.map((r) => [slash(r.path), r.id]));
      const maxPos = ctx.db.get<{ m: number | null }>("select max(position) as m from projects")?.m ?? -1;
      const rows: { id: string; path: string; name: string; position: number; fresh: boolean }[] = [];
      let skipped = 0;
      let read = 0;
      let next = maxPos + 1;
      for (const raw of [...listOf(json, "projects"), ...listOf(json, "items")]) {
        read++;
        if (!isRecord(raw)) {
          skipped++;
          continue;
        }
        const path = nonEmpty(raw.path);
        if (!path || hidden.has(slash(path))) {
          skipped++;
          continue;
        }
        const key = slash(path);
        const known = byPath.get(key);
        const id = known ?? ctx.newId();
        if (!known) byPath.set(key, id);
        const oldId = str(raw.id);
        if (oldId) ctx.ids.set("project", oldId, id);
        rows.push({ id, path, name: nonEmpty(raw.name)?.trim() ?? baseName(path), position: known ? -1 : next++, fresh: !known });
      }
      return () => {
        let written = 0;
        for (const r of rows) {
          if (r.fresh) {
            ctx.db.run("insert into projects (id, path, name, position) values (?, ?, ?, ?)", [r.id, r.path, r.name, r.position]);
            written++;
          } else {
            ctx.db.run("update projects set name = ? where id = ? and name = ''", [r.name, r.id]);
          }
        }
        return { read, written, skipped };
      };
    },
  };
}

function editorsSource(): ImportSource {
  return {
    id: "editors.json",
    file: "editors.json",
    prepare(json, ctx) {
      const found: [string, string][] = [];
      if (isRecord(json)) for (const id of ["vscode", "intellij"]) if (nonEmpty(json[id])) found.push([id, json[id] as string]);
      return () => {
        for (const [id, path] of found) ctx.db.run("insert into editors (id, path) values (?, ?) on conflict(id) do update set path = excluded.path", [id, path]);
        return { read: found.length, written: found.length, skipped: 0 };
      };
    },
  };
}

const PURPOSE_RENAMES: Record<string, string> = { untitled: "untitled-save", "rest-response": "http-save" };

function fileDialogSource(): ImportSource {
  return {
    id: "file-dialog.json",
    file: "file-dialog.json",
    prepare(json, ctx) {
      const entries: [string, string][] = [];
      let skipped = 0;
      if (isRecord(json) && isRecord(json.last)) {
        for (const [purpose, folder] of Object.entries(json.last)) {
          if (typeof folder !== "string" || folder === "") {
            skipped++;
            continue;
          }
          entries.push([`last.${PURPOSE_RENAMES[purpose] ?? purpose}`, folder]);
        }
      }
      const recents = isRecord(json) && Array.isArray(json.recents) ? json.recents.filter((r): r is string => typeof r === "string" && r !== "") : [];
      const keep = [...new Set(recents)].slice(0, RECENTS_MAX);
      if (keep.length) entries.push(["recents", JSON.stringify(keep)]);
      return () => {
        for (const [key, value] of entries) {
          ctx.db.run("insert into file_dialog (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
        }
        return { read: entries.length + skipped, written: entries.length, skipped };
      };
    },
  };
}

interface Placement {
  x: number;
  y: number;
  w: number;
  h: number;
  maximized: number;
}

function placementOf(json: unknown): Placement | undefined {
  if (!isRecord(json)) return undefined;
  const left = num(json.left);
  const top = num(json.top);
  const right = num(json.right);
  const bottom = num(json.bottom);
  if (left === undefined || top === undefined || right === undefined || bottom === undefined) return undefined;
  const w = right - left;
  const h = bottom - top;
  if (w <= 0 || h <= 0) return undefined;
  return { x: left, y: top, w, h, maximized: json.maximized === true || json.maximized === 1 ? 1 : 0 };
}

function windowSource(): ImportSource {
  return {
    id: "window.json",
    file: "window.json",
    prepare(json, ctx) {
      const p = placementOf(json);
      return () => {
        if (!p) return { read: 1, written: 0, skipped: 1 };
        ctx.db.run(
          `insert into window_state (id, kind, x, y, w, h, maximized) values ('main', 'main', ?, ?, ?, ?, ?)
           on conflict(id) do update set x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h, maximized = excluded.maximized`,
          [p.x, p.y, p.w, p.h, p.maximized],
        );
        return { read: 1, written: 1, skipped: 0 };
      };
    },
  };
}

function popoutAgentsSource(): ImportSource {
  return {
    id: "popout-agents.json",
    file: "popout-agents.json",
    prepare(json, ctx) {
      const p = placementOf(json);
      return () => {
        if (!p) return { read: 1, written: 0, skipped: 1 };
        // The open flag stays 0: the open set starts empty. Only the size is kept.
        ctx.db.run(
          `insert into window_state (id, kind, view, w, h, maximized, open) values ('popout-agents', 'popout', 'agents', ?, ?, 0, 0)
           on conflict(id) do update set w = excluded.w, h = excluded.h`,
          [p.w, p.h],
        );
        return { read: 1, written: 1, skipped: 0 };
      };
    },
  };
}

/** Name with " (2)", " (3)" for repeats within the run, in source order. */
function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${name} (${n})`;
    used.add(out.toLowerCase());
    return out;
  });
}

function connectionsSource(): ImportSource {
  return {
    id: "dbConnections.json",
    file: "dbConnections.json",
    async prepare(json, ctx) {
      const items = listOf(json).filter(isRecord);
      const valid = items.filter((r) => nonEmpty(r.name) && typeof r.url === "string" && typeof r.user === "string");
      const names = uniqueNames(valid.map((r) => (r.name as string).trim()));
      const existing = ctx.db.all<{ id: string; name: string; password_ref: string | null }>("select id, name, password_ref from sql_connection");
      const byName = new Map(existing.map((r) => [r.name.toLowerCase(), r]));
      const rows: { id: string; name: string; url: string; user: string; ref: string | null; position: number }[] = [];
      for (const [i, rec] of valid.entries()) {
        const name = names[i] as string;
        const known = byName.get(name.toLowerCase());
        const id = known?.id ?? ctx.newId();
        const oldId = str(rec.id);
        if (oldId) ctx.ids.set("connection", oldId, id);
        const password = oldId ? ctx.secret(passwordRef(oldId)) : undefined;
        let ref: string | null = known?.password_ref ?? null;
        if (password) {
          ref = passwordRef(id);
          await ctx.vault.set(ref, password);
        }
        rows.push({ id, name, url: rec.url as string, user: rec.user as string, ref, position: i });
      }
      const skipped = items.length - valid.length;
      return () => {
        for (const r of rows) {
          ctx.db.run(
            `insert into sql_connection (id, name, url, user, read_only_account, password_ref, position) values (?, ?, ?, ?, 0, ?, ?)
             on conflict(id) do update set name = excluded.name, url = excluded.url, user = excluded.user, password_ref = excluded.password_ref, position = excluded.position`,
            [r.id, r.name, r.url, r.user, r.ref, r.position],
          );
        }
        return { read: items.length, written: rows.length, skipped };
      };
    },
  };
}

const BASE_URL_VARS = ["baseUrl", "base_url", "url", "host"];

function hostOf(vars: { name: string; value: string; secret: boolean }[]): string[] {
  for (const name of BASE_URL_VARS) {
    const v = vars.find((x) => x.name === name && !x.secret);
    if (!v) continue;
    try {
      const url = new URL(v.value);
      if (url.protocol === "http:" || url.protocol === "https:") return [url.host.toLowerCase()];
    } catch {
      // not a URL: try the next name
    }
  }
  return [];
}

function secretBlob(ctx: ImportContext, oldId: string): Record<string, string> {
  const raw = ctx.secret(`environments:${oldId}:secrets`);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

function environmentsSource(): ImportSource {
  return {
    id: "environments.json",
    file: "environments.json",
    async prepare(json, ctx) {
      const items = listOf(json).filter(isRecord);
      const valid = items.filter((r) => nonEmpty(r.name) && Array.isArray(r.vars));
      const names = uniqueNames(valid.map((r) => (r.name as string).trim()));
      const existing = ctx.db.all<{ id: string; name: string }>("select id, name from rest_environment");
      const byName = new Map(existing.map((r) => [r.name.toLowerCase(), r.id]));
      interface Row {
        id: string;
        name: string;
        fresh: boolean;
        hosts: string[];
        position: number;
        vars: { name: string; value: string; secret: boolean; enabled: boolean }[];
      }
      const rows: Row[] = [];
      for (const [i, rec] of valid.entries()) {
        const name = names[i] as string;
        const known = byName.get(name.toLowerCase());
        const id = known ?? ctx.newId();
        const oldId = str(rec.id);
        if (oldId) ctx.ids.set("environment", oldId, id);
        const blob = oldId ? secretBlob(ctx, oldId) : {};
        const vars: Row["vars"] = [];
        const seen = new Set<string>();
        for (const v of rec.vars as unknown[]) {
          if (!isRecord(v) || typeof v.name !== "string" || v.name === "" || seen.has(v.name)) continue;
          seen.add(v.name);
          const secret = v.secret === true;
          const enabled = v.enabled !== false;
          if (!secret) {
            vars.push({ name: v.name, value: str(v.value) ?? "", secret: false, enabled });
            continue;
          }
          const value = blob[v.name] ?? (oldId ? ctx.secret(`environments:${oldId}:${v.name}`) : undefined);
          if (value) await ctx.vault.set(secretRef(id, v.name), value);
          vars.push({ name: v.name, value: "", secret: true, enabled });
        }
        rows.push({ id, name, fresh: !known, hosts: hostOf(vars), position: i, vars });
      }
      const skipped = items.length - valid.length;
      return () => {
        for (const r of rows) {
          if (r.fresh) {
            ctx.db.run("insert into rest_environment (id, name, hosts, position) values (?, ?, ?, ?)", [r.id, r.name, JSON.stringify(r.hosts), r.position]);
          } else {
            ctx.db.run("update rest_environment set position = ? where id = ?", [r.position, r.id]);
          }
          ctx.db.run("delete from rest_variable where environment_id = ?", [r.id]);
          for (const [p, v] of r.vars.entries()) {
            ctx.db.run("insert into rest_variable (environment_id, name, value, secret, enabled, position) values (?, ?, ?, ?, ?, ?)", [
              r.id,
              v.name,
              v.value,
              v.secret ? 1 : 0,
              v.enabled ? 1 : 0,
              p,
            ]);
          }
        }
        return { read: items.length, written: rows.length, skipped };
      };
    },
  };
}

const READ_WORDS = new Set(["select", "with", "explain", "show", "describe", "desc", "values"]);

/** A small first-keyword check (store does not depend on the lexer): anything but a read word is a write. */
function sqlIsWrite(sql: string): boolean {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").replace(/^[\s(]+/, "");
  const word = /^[A-Za-z]+/.exec(text)?.[0]?.toLowerCase();
  return !word || !READ_WORDS.has(word);
}

/** The newest `cap` reads and `cap` writes of a newest-first list, oldest first (so ids grow with time). */
function newest<T extends { at: number; write: boolean }>(list: T[], cap: number): T[] {
  const sorted = [...list].sort((a, b) => b.at - a.at);
  const counts = { read: 0, write: 0 };
  const kept = sorted.filter((e) => {
    const k = e.write ? "write" : "read";
    return counts[k]++ < cap;
  });
  return kept.reverse();
}

function sqlHistorySource(): ImportSource {
  return {
    id: "sql-history.json",
    file: "sql-history.json",
    prepare(json, ctx) {
      const all = listOf(json).filter(isRecord);
      const valid = all
        .filter((r) => typeof r.sql === "string" && typeof r.at === "number" && Number.isFinite(r.at))
        .map((r) => ({
          connection: str(r.connectionId) ?? "",
          sql: r.sql as string,
          at: r.at as number,
          ms: num(r.ms) ?? 0,
          rows: num(r.rows) ?? null,
          error: nonEmpty(r.error) ?? null,
          write: sqlIsWrite(r.sql as string),
        }));
      const kept = newest(valid, HISTORY_CAP);
      return () => {
        let written = 0;
        for (const e of kept) {
          const connectionId = ctx.ids.get("connection", e.connection) ?? "";
          const dup = ctx.db.get(
            "select 1 as x from sql_log where source = 'ui' and at = ? and sql = ? and connection_id = ?",
            [e.at, e.sql, connectionId],
          );
          if (dup) continue;
          ctx.db.run(
            "insert into sql_log (source, caller, write, connection_id, sql, at, ms, rows, error) values ('ui', '', ?, ?, ?, ?, ?, ?, ?)",
            [e.write ? 1 : 0, connectionId, e.sql, e.at, e.ms, e.rows, e.error],
          );
          written++;
        }
        return { read: all.length, written, skipped: all.length - kept.length };
      };
    },
  };
}

const SECRET_QUERY = /^(?:.*(?:token|secret|password|passwd|pwd|auth|signature|sig|credential)|api[-_]?key|key|access[-_]?key)$/i;

/** The URL as typed with credentials masked: userinfo password and the values of secret-looking query parameters. */
function maskUrl(url: string): string {
  let out = url.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@?#:]*):[^/@?#]*@/i, "$1:***@");
  const q = out.indexOf("?");
  if (q >= 0) {
    const hash = out.indexOf("#", q);
    const query = out.slice(q + 1, hash >= 0 ? hash : undefined);
    const masked = query
      .split("&")
      .map((pair) => {
        const eq = pair.indexOf("=");
        if (eq < 0) return pair;
        const key = pair.slice(0, eq);
        let decoded = key;
        try {
          decoded = decodeURIComponent(key);
        } catch {
          // keep the raw key
        }
        return SECRET_QUERY.test(decoded) ? `${key}=***` : pair;
      })
      .join("&");
    out = out.slice(0, q + 1) + masked + (hash >= 0 ? out.slice(hash) : "");
  }
  return out;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function restHistorySource(): ImportSource {
  return {
    id: "rest-history.json",
    file: "rest-history.json",
    prepare(json, ctx) {
      const all = listOf(json).filter(isRecord);
      const valid = all
        .filter((r) => typeof r.method === "string" && typeof r.url === "string" && typeof r.at === "number" && Number.isFinite(r.at))
        .map((r) => {
          const method = (r.method as string).toUpperCase();
          const body = isRecord(r.draft) ? str(r.draft.body) : undefined;
          return {
            method,
            url: maskUrl(r.url as string),
            at: r.at as number,
            status: num(r.status) ?? 0,
            ms: num(r.ms) ?? 0,
            reqSize: body ? Buffer.byteLength(body) : 0,
            error: nonEmpty(r.error) ?? null,
            write: !READ_METHODS.has(method),
          };
        });
      const kept = newest(valid, HISTORY_CAP);
      return () => {
        let written = 0;
        for (const e of kept) {
          const dup = ctx.db.get("select 1 as x from http_log where source = 'ui' and at = ? and method = ? and url = ?", [e.at, e.method, e.url]);
          if (dup) continue;
          ctx.db.run(
            "insert into http_log (source, caller, write, environment, method, url, status, ms, req_size, res_size, error, at) values ('ui', '', ?, '', ?, ?, ?, ?, ?, 0, ?, ?)",
            [e.write ? 1 : 0, e.method, e.url, e.status, e.ms, e.reqSize, e.error, e.at],
          );
          written++;
        }
        return { read: all.length, written, skipped: all.length - kept.length };
      };
    },
  };
}

export function coreDataSources(): ImportSource[] {
  return [
    projectsSource(),
    editorsSource(),
    fileDialogSource(),
    windowSource(),
    popoutAgentsSource(),
    connectionsSource(),
    environmentsSource(),
    sqlHistorySource(),
    restHistorySource(),
  ];
}
