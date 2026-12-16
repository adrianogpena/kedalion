import { AppError, tool } from "@kedalion/contract";
import type { DataProjectDefault } from "@kedalion/contract/data-store";
import { kubectl } from "@kedalion/kube";
import type { ToolCtx } from "@kedalion/mcp";
import { z } from "zod";
import { dataDeps } from "./routes";
import type { DataAdmin } from "./store";

const NO_CONNECTIONS = "No saved connections. The user adds one in Settings > Data.";
const NO_ENVIRONMENTS = "No environments. {{$uuid}}, {{$timestamp}}, {{$isoTimestamp}} and {{$randomInt}} still work.";

const clamp = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.trunc(v), min), max) : def;
const fold = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

function adminStore(): DataAdmin {
  if (!dataDeps.ready) throw new AppError("internal", "not_ready", "The data module is not ready.");
  return dataDeps.get().store;
}

function defaultsOf(store: DataAdmin, ctx: ToolCtx): DataProjectDefault | undefined {
  return ctx.caller.projectId ? store.defaults.forProject(ctx.caller.projectId) : undefined;
}

function sqlSection(store: DataAdmin, d: DataProjectDefault | undefined): string {
  const all = store.connections.list();
  if (all.length === 0) return NO_CONNECTIONS;
  const rows = all.map((c) =>
    [c.name, c.url, c.user, c.readOnlyAccount ? "yes" : "no", d?.connectionId === c.id ? "yes" : "no", c.isDefault ? "yes" : "no"].map((x) => x.replace(/[\t\r\n]+/g, " ")).join("\t"),
  );
  return ["name\turl\tuser\treadOnlyAccount\tprojectDefault\tdefault", ...rows].join("\n");
}

async function restSection(store: DataAdmin, d: DataProjectDefault | undefined): Promise<string> {
  const all = store.environments.list();
  if (all.length === 0) return NO_ENVIRONMENTS;
  const lines: string[] = [];
  for (const env of all) {
    const parts: string[] = [];
    for (const v of env.vars) {
      if (!v.enabled) continue;
      if (v.secret) {
        const set = await store.environments.resolveSecret(env.id, v.name).then((x) => x !== undefined, () => false);
        parts.push(`${v.name}=<secret ${set ? "set" : "unset"}>`);
      } else parts.push(`${v.name}=${fold(v.value, 80)}`);
    }
    const hosts = env.hosts.length ? ` [hosts: ${env.hosts.join(", ")}]` : "";
    lines.push(`${env.name}${hosts}: ${parts.join(", ") || "no variables"}${d?.environmentId === env.id ? " [project default]" : ""}`);
  }
  return lines.join("\n");
}

async function kubeSection(d: DataProjectDefault | undefined, signal: AbortSignal): Promise<string> {
  try {
    const names = (await kubectl(["config", "get-contexts", "-o", "name"], { signal, timeout: 10_000 }))
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) return "No contexts.";
    const current = await kubectl(["config", "current-context"], { signal, timeout: 10_000 }).then((s) => s.trim(), () => "");
    return names
      .map((n) => {
        const mark = d?.kubeContext === n ? ` [project default${d.kubeNamespace ? `, namespace ${d.kubeNamespace}` : ""}]` : "";
        return `${n === current ? "* " : "  "}${n}${mark}`;
      })
      .join("\n");
  } catch (e) {
    if (e instanceof AppError && e.code === "aborted") throw e;
    return e instanceof Error ? e.message : String(e);
  }
}

const sourcesInput = z.object({
  kind: z.enum(["sql", "rest", "kube"]).optional().describe("sql, rest or kube (default all three)."),
});

export const dataSources = tool<ToolCtx, typeof sourcesInput>({
  name: "data_sources",
  title: "Data sources",
  description:
    "List what this session may choose from, one section per kind: SQL connections (name, url, user, read-only account), REST environments (plain values, secrets as set or unset, allowed hosts) and kube contexts (current marked). The project defaults, if the user set any, are marked. Passwords and secret values are never shown. Never pick a source the user did not name, except a marked project default for reads.",
  input: sourcesInput,
  annotations: { readOnlyHint: true, idempotentHint: true },
  async handler(ctx, a) {
    const store = adminStore();
    const d = defaultsOf(store, ctx);
    const kinds = a.kind ? [a.kind] : (["sql", "rest", "kube"] as const);
    const sections: string[] = [];
    for (const k of kinds) {
      const body = k === "sql" ? sqlSection(store, d) : k === "rest" ? await restSection(store, d) : await kubeSection(d, ctx.signal);
      sections.push(`== ${k} ==\n${body}`);
    }
    return sections.join("\n\n");
  },
});

const pad = (n: number) => String(n).padStart(2, "0");
const localTime = (ms: number) => {
  const t = new Date(ms);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
};

const recentInput = z.object({
  kind: z.enum(["sql", "http"]).optional().describe("sql or http (default both)."),
  writesOnly: z.boolean().optional().describe("Only calls that changed something (default false)."),
  limit: z.number().optional().describe("Most calls returned (default 20, 1-100)."),
});

export const dataRecent = tool<ToolCtx, typeof recentInput>({
  name: "data_recent",
  title: "Recent data calls",
  description:
    "List this session's own last SQL and HTTP calls (statement or URL, connection or environment, read or write, time, result), newest first. Use it after a context compaction to recover what you ran and wrote. Calls of other sessions and kube calls are not listed.",
  input: recentInput,
  annotations: { readOnlyHint: true, idempotentHint: true },
  handler(ctx, a) {
    const store = adminStore();
    const caller = ctx.caller.launchId ?? "anonymous";
    const limit = clamp(a.limit, 20, 1, 100);
    const rows: { at: number; id: number; line: string; write: boolean }[] = [];
    if (a.kind !== "http") {
      for (const r of store.logList("sql", "mcp")) {
        if (r.caller !== caller || !("sql" in r)) continue;
        const name = store.connections.get(r.connectionId)?.name ?? r.connectionId;
        const result = r.error ? fold(r.error, 200) : String(r.rows ?? "");
        rows.push({ at: r.at, id: r.id, write: r.write, line: `${localTime(r.at)}\tsql\t${name}\t${r.write ? "write" : "read"}\t${r.ms} ms\t${result}\t${fold(r.sql, 200)}` });
      }
    }
    if (a.kind !== "sql") {
      for (const r of store.logList("http", "mcp")) {
        if (r.caller !== caller || !("url" in r)) continue;
        const result = r.error ? fold(r.error, 200) : String(r.status);
        rows.push({ at: r.at, id: r.id, write: r.write, line: `${localTime(r.at)}\thttp\t${r.environment || "-"}\t${r.write ? "write" : "read"}\t${r.ms} ms\t${result}\t${r.method} ${r.url}` });
      }
    }
    const shown = rows
      .filter((r) => !a.writesOnly || r.write)
      .sort((x, y) => y.at - x.at || y.id - x.id)
      .slice(0, limit);
    if (shown.length === 0) return "No calls recorded for this session.";
    return { text: [`[recent] ${shown.length} call(s) of this session`, ...shown.map((r) => r.line)].join("\n"), hint: "Lower limit." };
  },
});

/** The `data_sources` and `data_recent` tools. */
export const dataTools = [dataSources, dataRecent];
