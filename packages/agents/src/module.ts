import { defineModule, late } from "@kedalion/core";
import { CLAUDE_LAUNCHER_KIND } from "./launch/launcher";
import { agentsMigrations } from "./state/migration";
import { agentsRoutes, agentsSettings, agentsTopics, type AgentsService } from "./ext/g15";
import { agentsRuntimeOptions, createAgentsRuntime, type AgentsRuntime } from "./ext/g16";

const service = late<AgentsService>("agents service");
const runtime = late<AgentsRuntime>("agents runtime");

/** The `claude` terminal launcher: the entry exists at load time and delegates to the runtime once `start` has built it. */
const claudeLauncher = {
  kind: CLAUDE_LAUNCHER_KIND,
  launcher: {
    label: "Claude",
    available: () => (runtime.ready ? (runtime.get().launcher.launcher.available?.() ?? true) : true),
    parse: (args: unknown) => (runtime.ready ? runtime.get().launcher.launcher.parse(args) : null),
    command: (args: unknown, ctx: { shell: string[] }) => runtime.get().launcher.launcher.command(args, ctx),
    env: (args: unknown) => runtime.get().launcher.launcher.env?.(args) ?? {},
    meta: (args: unknown) => runtime.get().launcher.launcher.meta?.(args) ?? {},
  },
};

/** The `agents` feature module (server part): sessions, status, hooks, launcher, usage, accounts, tree, trash. */
export const agentsModule = defineModule({
  id: "agents",
  routes: agentsRoutes(() => service.get()),
  topics: agentsTopics(),
  settings: agentsSettings(),
  migrations: agentsMigrations,
  launchers: [claudeLauncher],
  async start(mctx) {
    const rt = await createAgentsRuntime(mctx, agentsRuntimeOptions);
    runtime.set(rt);
    service.set(rt.service);
  },
  quitGuard: () => (runtime.ready ? runtime.get().quitGuard() : undefined),
  async onQuit() {
    if (!runtime.ready) return;
    runtime.get().quit();
    await runtime.get().stop();
  },
  async restore() {
    if (runtime.ready) await runtime.get().restore();
  },
});
