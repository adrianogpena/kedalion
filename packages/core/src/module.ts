import { coreMigration1 } from "./migrations/core-1";
import { collectQuitGuards, createCoreRoutes, type CoreModuleDeps } from "./core-module";
import { late } from "./late";
import { defineModule } from "./registry";

/** What only the app knows; set it before boot with `coreHost.set(...)`. */
export type CoreHost = Pick<CoreModuleDeps, "info" | "openConfigFile" | "openFolder" | "exit" | "quit" | "quitDelayMs" | "setTimer" | "windows" | "tickets">;

export const coreHost = late<CoreHost>("core host");
const deps = late<CoreModuleDeps>("core module");

export const coreModule = defineModule({
  id: "core",
  migrations: [coreMigration1],
  routes: createCoreRoutes(() => deps.get()),
  start(mctx) {
    deps.set({
      ...coreHost.get(),
      ctx: mctx.ctx,
      config: mctx.config,
      confirm: mctx.confirm,
      approvals: mctx.ctx.approvals,
      publish: (name, data) => mctx.topics.publish(name, data),
      settings: () => mctx.registry.settings,
      ...(mctx.tickets ? { tickets: mctx.tickets } : {}),
      quitGuards: () => collectQuitGuards(mctx.registry.modules, mctx.ctx),
    });
  },
});
