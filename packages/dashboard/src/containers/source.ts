import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { notifyField, sourceError, toolMissing } from "../ext/g3";
import type { DashboardSource, PanelField, PanelKind, SourceCtx } from "../types";
import {
  containerTone,
  isContainerName,
  isDockerDown,
  isMachineDown,
  parseDocker,
  parseLogFiles,
  parsePinned,
  parsePodman,
  sortPinned,
  type Container,
  type ContainerTone,
} from "./model";

export type Engine = "podman" | "docker";

export interface ContainersConfig {
  engine: string;
  pinned: string;
  showStopped: boolean;
  logFiles: string;
  notify: boolean;
}

export interface ContainersData {
  machineDown: boolean;
  engine: Engine;
  containers: (Container & { tone: ContainerTone })[];
}

const LOG_TAIL = 500;
const FILE_TAIL_BYTES = 512 * 1024;

export function containerFields(): PanelField[] {
  return [
    { key: "engine", type: "enum", default: "podman", values: ["podman", "docker"] },
    { key: "pinned", type: "text", default: "", maxLength: 2000, hidden: true },
    { key: "showStopped", type: "boolean", default: true },
    { key: "logFiles", type: "text", default: "", maxLength: 4000, hidden: true },
    notifyField(true),
  ];
}

const engineOf = (config: ContainersConfig): Engine => (config.engine === "docker" ? "docker" : "podman");

const abortError = (): Error => new DOMException("The operation was aborted.", "AbortError");

async function exec(ctx: SourceCtx, engine: Engine, args: string[], timeout: number) {
  let r;
  try {
    r = await ctx.run(engine, args, { timeout, signal: ctx.signal });
  } catch {
    throw toolMissing(engine);
  }
  if (r.aborted || ctx.signal.aborted) throw abortError();
  return r;
}

const failure = (engine: Engine, what: string, r: { code: number | null; stderr: string; timedOut: boolean }) =>
  sourceError("upstream", `${[engine, what].filter(Boolean).join(" ")} failed.`, r.timedOut ? "timed out" : r.stderr.trim() || `exit ${r.code}`);

async function list(config: ContainersConfig, ctx: SourceCtx): Promise<ContainersData> {
  const engine = engineOf(config);
  const argv = engine === "docker" ? ["ps", "-a", "--format", "{{json .}}"] : ["ps", "-a", "--format", "json"];
  const r = await exec(ctx, engine, argv, 30_000);
  if (r.timedOut || r.code !== 0) {
    if (!r.timedOut && (engine === "podman" ? isMachineDown(r.stderr) : isDockerDown(r.stderr))) return { machineDown: true, engine, containers: [] };
    throw failure(engine, "", r);
  }
  const all = engine === "docker" ? parseDocker(r.stdout) : parsePodman(r.stdout);
  const containers = sortPinned(all, parsePinned(config.pinned ?? "")).map((c) => ({ ...c, tone: containerTone(c) }));
  return { machineDown: false, engine, containers };
}

function nameOf(payload: unknown): string {
  const name = (payload as { name?: unknown } | null)?.name;
  if (typeof name !== "string" || !isContainerName(name)) throw sourceError("upstream", "Invalid container name.");
  return name;
}

const control =
  (verb: "start" | "stop" | "restart") =>
  async (payload: unknown, config: ContainersConfig, ctx: SourceCtx): Promise<null> => {
    const engine = engineOf(config);
    const r = await exec(ctx, engine, [verb, nameOf(payload)], 60_000);
    if (r.timedOut || r.code !== 0) throw failure(engine, verb, r);
    return null;
  };

async function logs(payload: unknown, config: ContainersConfig, ctx: SourceCtx): Promise<{ lines: string[] }> {
  const engine = engineOf(config);
  const r = await exec(ctx, engine, ["logs", "--tail", String(LOG_TAIL), nameOf(payload)], 30_000);
  if (r.timedOut || r.code !== 0) throw failure(engine, "logs", r);
  return { lines: `${r.stdout}\n${r.stderr}`.split(/\r?\n/).filter((l) => l !== "").slice(-LOG_TAIL) };
}

async function fileLogs(payload: unknown, config: ContainersConfig): Promise<{ lines: string[] }> {
  const path = (payload as { path?: unknown } | null)?.path;
  if (typeof path !== "string" || !path || path.length > 1000 || path.includes("\0") || !isAbsolute(path)) {
    throw sourceError("upstream", "Enter an absolute file path.");
  }
  if (!Object.values(parseLogFiles(config.logFiles ?? "")).includes(path)) {
    throw sourceError("upstream", "That file is not in the panel's log files.");
  }
  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    throw sourceError("upstream", "File not found.", path);
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - FILE_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    let read = 0;
    while (read < buf.length) {
      const { bytesRead } = await handle.read(buf, read, buf.length - read, start + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    const lines = buf.subarray(0, read).toString("utf8").split(/\r?\n/);
    if (start > 0) lines.shift();
    return { lines: lines.filter((l) => l !== "").slice(-LOG_TAIL) };
  } finally {
    await handle.close();
  }
}

const isUp = (c: Container): boolean => c.state === "running" && !/unhealthy/i.test(c.status);
const lineOf = (c: Container): string => `${c.name} is ${/unhealthy/i.test(c.status) ? "unhealthy" : c.state || "stopped"}`;

export function createContainersSource(): DashboardSource<ContainersConfig, ContainersData> {
  return {
    id: "containers",
    fields: containerFields(),
    ttl: 30_000,
    minIntervalMs: 30_000,
    notifies: true,
    async fetch(config, ctx) {
      const data = await list(config, ctx);
      if (!data.machineDown) {
        ctx.changes(
          data.containers,
          {
            key: (c) => c.name,
            sig: (c) => (isUp(c) ? "up" : "down"),
            title: "Containers",
            line: (c) => (isUp(c) ? `${c.name} recovered` : lineOf(c)),
            events: (c, prev) => (isUp(c) ? (prev === "down" ? [{ heading: "", line: `${c.name} recovered` }] : []) : [{ heading: "", line: lineOf(c) }]),
            panel: "containers",
          },
          data.engine,
        );
      }
      return data;
    },
    actions: {
      start: control("start"),
      stop: control("stop"),
      restart: control("restart"),
      logs,
      "file-logs": (payload, config) => fileLogs(payload, config),
      async "machine-start"(_payload, config, ctx) {
        if (engineOf(config) !== "podman") throw sourceError("upstream", "Only Podman has a machine.");
        const r = await exec(ctx, "podman", ["machine", "start"], 120_000);
        if (r.timedOut || r.code !== 0) throw failure("podman", "machine start", r);
        return null;
      },
    },
  };
}

export function containerKinds(): PanelKind[] {
  return [
    {
      id: "containers",
      category: "core",
      size: { w: 10, h: 10, minW: 2, minH: 4 },
      fields: containerFields(),
      source: "containers",
      pauseOffscreen: false,
    },
  ];
}
