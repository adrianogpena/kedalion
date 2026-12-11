import { expect, test } from "bun:test";
import { createCoreModule } from "../src/core-module";

function quitRoute(deps: { quit?: () => Promise<boolean> }) {
  const exits: number[] = [];
  const timers: (() => void)[] = [];
  const mod = createCoreModule({
    ctx: {} as never,
    config: {} as never,
    confirm: {} as never,
    approvals: {} as never,
    info: () => ({}),
    openConfigFile: () => {},
    quitGuards: () => [() => "must not be asked"],
    exit: () => void exits.push(1),
    setTimer: (fn) => void timers.push(fn),
    ...deps,
  });
  const call = () => mod.routes.find((r) => r.def.id === "app.quit")!.handler({}, {} as never) as Promise<unknown>;
  return { call, exits, timers };
}

test("app.quit uses the host quit when set and answers its result", async () => {
  const yes = quitRoute({ quit: async () => true });
  expect(await yes.call()).toEqual({ quitting: true });
  expect(yes.timers).toEqual([]);
  expect(yes.exits).toEqual([]);

  const no = quitRoute({ quit: async () => false });
  expect(await no.call()).toEqual({ quitting: false });
});
