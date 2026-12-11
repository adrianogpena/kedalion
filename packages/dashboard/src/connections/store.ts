import { randomBytes } from "node:crypto";
import type { Db, ModuleContext, Unsubscribe } from "@kedalion/core";
import type { run } from "@kedalion/proc";
import { dashboardInvalid, dashboardNotFound, sourceError, sourceFetch } from "../base/errors";
import type { ConnectionInput, ConnectionStore, ConnectionTest, ConnectionType, PublicConnection, ResolvedConnection } from "../types";

export const GITHUB_API = "https://api.github.com";
export const TODOIST_API = "https://api.todoist.com/api/v1";
export const MAX_CONNECTIONS = 50;
const MAX_TEXT = 200;
const MAX_TOKEN = 4096;
const GH_TIMEOUT_MS = 15_000;

export interface ConnectionStoreDeps {
  db: Db;
  vault: ModuleContext["vault"];
  fetch: typeof fetch;
  run: typeof run;
  randomId?: () => string;
}

interface Row {
  id: string;
  type: string;
  name: string;
  position: number;
  base_url: string;
  user: string | null;
  token_ref: string | null;
}

export const isConnectionType = (v: unknown): v is ConnectionType => v === "jira" || v === "github" || v === "todoist";
export const tokenRef = (id: string): string => `dashboardConnections:${id}:token`;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

function cleanUrl(raw: string, type: ConnectionType): string {
  const value = raw || (type === "github" ? GITHUB_API : type === "todoist" ? TODOIST_API : "");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw dashboardInvalid("Enter a valid http(s) address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw dashboardInvalid("Enter a valid http(s) address.");
  return url.href.replace(/\/+$/, "");
}

/** The host `gh auth token --hostname` needs for a GitHub API base URL, or undefined for github.com. */
export function ghHostname(baseUrl: string): string | undefined {
  const host = new URL(baseUrl).host;
  return host === new URL(GITHUB_API).host || host === "github.com" ? undefined : host;
}

/** The `Authorization` value: Jira with a user is basic auth (email + API token), otherwise bearer. */
export function authHeader(c: { user?: string; token: string }, type: ConnectionType): string {
  if (type === "jira" && c.user) return `Basic ${Buffer.from(`${c.user}:${c.token}`).toString("base64")}`;
  return `Bearer ${c.token}`;
}

const publicOf = (r: Row): PublicConnection => ({
  id: r.id,
  type: r.type as ConnectionType,
  name: r.name,
  baseUrl: r.base_url,
  ...(r.user ? { user: r.user } : {}),
  hasToken: r.token_ref !== null,
});

export function createConnectionStore(deps: ConnectionStoreDeps): ConnectionStore {
  const { db, vault } = deps;
  const randomId = deps.randomId ?? (() => randomBytes(6).toString("hex"));
  const listeners = new Set<(type: ConnectionType) => void>();
  const ghTokens = new Map<string, Promise<string>>();
  let queue: Promise<unknown> = Promise.resolve();

  const locked = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };
  const emit = (type: ConnectionType) => {
    for (const cb of [...listeners]) cb(type);
  };
  const rows = (): Row[] =>
    db.all<Row>("SELECT id, type, name, position, base_url, user, token_ref FROM dashboard_connection ORDER BY position, rowid").filter((r) => isConnectionType(r.type));
  const rowOf = (id: string): Row | undefined => rows().find((r) => r.id === id);

  function ghToken(baseUrl: string): Promise<string> {
    const cached = ghTokens.get(baseUrl);
    if (cached) return cached;
    const host = ghHostname(baseUrl);
    const p = (async () => {
      let res: Awaited<ReturnType<typeof run>>;
      try {
        res = await deps.run("gh", ["auth", "token", ...(host ? ["--hostname", host] : [])], { timeout: GH_TIMEOUT_MS });
      } catch {
        throw sourceError("not-configured", "The GitHub CLI (gh) is not installed.");
      }
      const token = res.stdout.trim();
      if (res.code !== 0 || !token) throw sourceError("not-configured", "The GitHub CLI (gh) has no token; run gh auth login.");
      return token;
    })();
    ghTokens.set(baseUrl, p);
    p.catch(() => {
      if (ghTokens.get(baseUrl) === p) ghTokens.delete(baseUrl);
    });
    return p;
  }

  async function resolveRow(r: Row): Promise<ResolvedConnection> {
    const type = r.type as ConnectionType;
    let token = r.token_ref ? ((await vault.get(r.token_ref)) ?? "") : "";
    if (!token && type === "github") token = await ghToken(r.base_url);
    if (!token) throw sourceError("not-configured", "The connection has no token.");
    const user = r.user || undefined;
    return {
      id: r.id,
      type,
      baseUrl: r.base_url,
      ...(user ? { user } : {}),
      token,
      headers: { Authorization: authHeader({ user, token }, type), Accept: "application/json", "User-Agent": "Kedalion" },
    };
  }

  return {
    list: () => rows().map(publicOf),
    has: (type) => rows().some((r) => r.type === type),
    dropToken: (baseUrl) => void ghTokens.delete(baseUrl),
    onChange(cb): Unsubscribe {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },

    async resolve(type) {
      const r = rows().find((x) => x.type === type);
      if (!r) throw sourceError("not-configured", "The connection is not set up.");
      return resolveRow(r);
    },

    save(input: ConnectionInput): Promise<PublicConnection> {
      return locked(async () => {
        const all = rows();
        const prev = input.id === undefined ? undefined : all.find((r) => r.id === input.id);
        if (input.id !== undefined && !prev) throw dashboardNotFound("This connection no longer exists.");
        const type = prev?.type ?? input.type;
        if (!isConnectionType(type)) throw dashboardInvalid("Choose Jira, GitHub or Todoist.");
        const name = str(input.name, MAX_TEXT);
        if (!name) throw dashboardInvalid("Enter a name.");
        const baseUrl = cleanUrl(str(input.baseUrl, 2000), type);
        const user = str(input.user, MAX_TEXT);
        const token = str(input.token, MAX_TOKEN);
        if (!prev && all.length >= MAX_CONNECTIONS) throw dashboardInvalid("Too many connections.");

        let id = prev?.id;
        if (!id) {
          do id = randomId();
          while (all.some((r) => r.id === id));
        }
        let ref = prev?.token_ref ?? null;
        if (token) {
          ref = tokenRef(id);
          await vault.set(ref, token);
        } else if (input.clearToken === true && ref) {
          await vault.remove(ref);
          ref = null;
        }
        if (prev) {
          db.run("UPDATE dashboard_connection SET name = ?, base_url = ?, user = ?, token_ref = ? WHERE id = ?", [name, baseUrl, user || null, ref, id]);
        } else {
          const position = all.reduce((m, r) => Math.max(m, r.position), 0) + 1;
          db.run("INSERT INTO dashboard_connection (id, type, name, position, base_url, user, token_ref) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, type, name, position, baseUrl, user || null, ref]);
        }
        ghTokens.delete(baseUrl);
        if (prev) ghTokens.delete(prev.base_url);
        emit(type);
        return publicOf(rowOf(id)!);
      });
    },

    remove(id: string): Promise<void> {
      return locked(async () => {
        const r = rowOf(id);
        if (!r) return;
        db.run("DELETE FROM dashboard_connection WHERE id = ?", [id]);
        await vault.remove(r.token_ref ?? tokenRef(id));
        ghTokens.delete(r.base_url);
        emit(r.type as ConnectionType);
      });
    },

    async test(id: string, signal?: AbortSignal): Promise<ConnectionTest> {
      const r = rowOf(id);
      if (!r) return { ok: false, error: { code: "source-not-configured", message: "The connection is not set up." } };
      ghTokens.delete(r.base_url);
      const type = r.type as ConnectionType;
      try {
        const c = await resolveRow(r);
        const url = type === "github" ? `${c.baseUrl}/user` : type === "todoist" ? `${c.baseUrl}/projects?limit=1` : `${c.baseUrl}/rest/api/2/myself`;
        const res = await sourceFetch({ fetch: deps.fetch, signal: signal ?? new AbortController().signal, now: Date.now }, url, { headers: c.headers });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const user = [body.login, body.displayName, body.name, body.emailAddress].find((v): v is string => typeof v === "string" && v !== "");
        return user === undefined ? { ok: true } : { ok: true, user };
      } catch (err) {
        const e = err as { code?: unknown; message?: unknown };
        if (typeof e.code !== "string" || !e.code.startsWith("source-")) throw err;
        return { ok: false, error: { code: e.code, message: typeof e.message === "string" ? e.message : "" } };
      }
    },
  };
}
