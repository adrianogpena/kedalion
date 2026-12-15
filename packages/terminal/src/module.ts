import { statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AppError } from "@kedalion/contract";
import { defineModule, type ModuleContext } from "@kedalion/core";
import { defaultLookup, openHolder, openRoutes, getCwdResolver } from "./open";
import { collectLaunchers } from "./launchers";
import { terminalHolder, sessionRoutes } from "./routes";
import { createSessions, type Sessions } from "./sessions";
import { readTerminalSettings, terminalSettings } from "./settings";
import { createTerminalSocket, type TerminalSocket, type TicketPort } from "./socket";

let coreIssuer: TicketPort | undefined;

/** Boot (P3) passes the core's `auth.issueTicket` here until `ModuleContext` carries an issuer. */
export function setCoreTicketIssuer(p: TicketPort | undefined): void {
  coreIssuer = p;
}

const tickets: TicketPort = {
  issue() {
    if (!coreIssuer) throw new AppError("internal", "notReady", "The terminal socket is not ready.");
    return coreIssuer.issue();
  },
};

let sessions: Sessions | undefined;
let socket: TerminalSocket | undefined;

/** The terminal websocket (`upgrade`, `handler`) once the module started; mount it at `TERMINAL_SOCKET_PATH`. */
export function terminalSocket(): TerminalSocket | undefined {
  return socket;
}

/** The `terminal` module: PTY sessions, shells, profiles, shell integration and launchers. */
export const terminalModule = defineModule({
  id: "terminal",
  routes: [...sessionRoutes, ...openRoutes],
  settings: terminalSettings,
  launchers: [],
  start(mctx: ModuleContext) {
    const settings = () => readTerminalSettings(mctx.config.get());
    const issuer = (mctx as unknown as { tickets?: TicketPort }).tickets;
    if (issuer) setCoreTicketIssuer(issuer);
    sessions = createSessions({ max: 100, scrollback: () => settings().scrollback });
    terminalHolder.set({ sessions, tickets });
    socket = createTerminalSocket({ sessions, tickets });
    const launchers = collectLaunchers(mctx.registry.modules);
    openHolder.set({
      sessions,
      settings,
      lookup: () => ({ ...defaultLookup(), isApproved: (key) => mctx.ctx.approvals.isApproved(key) }),
      launchers: () => launchers,
      resolveCwd: () =>
        getCwdResolver() ??
        (async (root, path) => {
          const project = (await mctx.ctx.stores.projects.list()).find((p) => p.id === root);
          const dir = project ? resolve(project.path, path) : "";
          const rel = project ? relative(project.path, dir) : "";
          if (!project || rel.startsWith("..") || isAbsolute(rel) || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
            throw new AppError("invalid", "terminalNoResolver", "Working directory not found.");
          }
          return dir;
        }),
      integrationDir: join(mctx.home, "shell"),
      warn: (m) => mctx.log.warn(m),
    });
  },
  onQuit() {
    sessions?.closeAll();
  },
});
