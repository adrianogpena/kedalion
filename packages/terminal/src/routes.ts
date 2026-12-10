import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { route } from "@kedalion/contract";
import { late, type RouteImpl } from "@kedalion/core";
import { z } from "zod";
import { bind, type TicketPort } from "./socket";
import type { Sessions } from "./sessions";

export interface TerminalHost {
  sessions: Sessions;
  tickets: TicketPort;
}

/** Filled by the terminal module's `start`. */
export const terminalHolder = late<TerminalHost>("terminal");

const MAX_RESOLVE = 100;
const MAX_PATH = 1024;

const session = z.string().min(1).max(100);

export const attachRoute = route({
  id: "terminal.attach",
  input: z.strictObject({ session, view: z.enum(["interactive", "preview"]).optional() }),
  output: z.strictObject({ session: z.string(), ticket: z.string() }),
});
export const closeRoute = route({
  id: "terminal.close",
  input: z.strictObject({ session }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const labelRoute = route({
  id: "terminal.label",
  input: z.strictObject({ session, label: z.string().max(1000) }),
  output: z.strictObject({ ok: z.literal(true) }),
});
export const sessionsRoute = route({
  id: "terminal.sessions",
  input: z.strictObject({}),
  output: z.array(z.looseObject({ id: z.string() })),
});
export const resolvePathsRoute = route({
  id: "terminal.resolvePaths",
  input: z.strictObject({ session, paths: z.array(z.string().max(100_000)).max(MAX_RESOLVE) }),
  output: z.array(z.string().nullable()),
});

export const sessionRouteDefs = [attachRoute, closeRoute, labelRoute, sessionsRoute, resolvePathsRoute] as const;

/**
 * The absolute path of `p` (from a terminal line) when it exists: relative to `cwd`, `~` is home, and a Git Bash
 * `/c/...` is `C:/...` on Windows. A folder ends with `/`. Null when there is nothing there.
 */
export function resolveTerminalPath(
  p: string,
  cwd: string,
  platform: string,
  kind: (path: string) => "file" | "dir" | null,
  home = homedir(),
): string | null {
  if (!p || p.length > MAX_PATH || p.includes("\0")) return null;
  let path = p;
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) path = home + path.slice(1);
  if (platform === "win32") {
    const msys = /^\/([a-zA-Z])(\/.*)?$/.exec(path);
    if (msys) path = `${msys[1]!.toUpperCase()}:${msys[2] ?? "/"}`;
  }
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const k = kind(abs);
  return k === "dir" ? `${abs.replace(/[\\/]+$/, "")}/` : k === "file" ? abs : null;
}

function fsKind(path: string): "file" | "dir" | null {
  try {
    const s = statSync(path);
    return s.isDirectory() ? "dir" : "file";
  } catch {
    return null;
  }
}

/** `terminal.attach`, `.close`, `.label`, `.sessions` and `.resolvePaths`; `open` and the lists are added by the module. */
export const sessionRoutes: RouteImpl[] = [
  {
    def: attachRoute,
    handler: (i: { session: string; view?: "interactive" | "preview" }) => {
      const { sessions, tickets } = terminalHolder.get();
      sessions.info(i.session);
      const ticket = tickets.issue();
      bind(ticket, { session: i.session, view: i.view ?? "interactive" });
      return { session: i.session, ticket };
    },
  },
  {
    def: closeRoute,
    handler: (i: { session: string }) => {
      terminalHolder.get().sessions.close(i.session);
      return { ok: true as const };
    },
  },
  {
    def: labelRoute,
    handler: (i: { session: string; label: string }) => {
      terminalHolder.get().sessions.label(i.session, i.label);
      return { ok: true as const };
    },
  },
  { def: sessionsRoute, handler: () => terminalHolder.get().sessions.list() },
  {
    def: resolvePathsRoute,
    handler: (i: { session: string; paths: string[] }) => {
      const cwd = terminalHolder.get().sessions.cwdOf(i.session);
      return i.paths.map((p) => resolveTerminalPath(p, cwd, process.platform, fsKind));
    },
  },
];
