import { expect, test } from "bun:test";
import { coreTopics, setting, settingsGroup } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";
import { createAuth } from "../src/auth";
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

function routeOf(id: string, extra: Record<string, unknown>) {
  const mod = createCoreModule({
    ctx: {} as never,
    config: {} as never,
    confirm: {} as never,
    approvals: {} as never,
    info: () => ({}),
    openConfigFile: () => {},
    quitGuards: () => [],
    exit: () => {},
    ...extra,
  });
  return () => mod.routes.find((r) => r.def.id === id)!.handler({}, {} as never) as unknown;
}

test("socket.ticket answers a ticket that works once", async () => {
  const auth = createAuth();
  const call = routeOf("socket.ticket", { tickets: { issue: () => auth.issueTicket() } });
  const { ticket } = (await call()) as { ticket: string };
  expect(ticket.length).toBeGreaterThan(8);
  expect(auth.consumeTicket(ticket)).toBe(true);
  expect(auth.consumeTicket(ticket)).toBe(false);
  expect(((await call()) as { ticket: string }).ticket).not.toBe(ticket);
});

test("config.schema lists the app groups and a module group with nested dotted keys", async () => {
  const mod = settingsGroup("mod", {
    size: setting(z.number().int().min(1), { label: "Size", default: 3, needsRestart: true }),
    inner: settingsGroup("inner", { on: setting(z.boolean(), { label: "On", default: true }) }).prefault({}),
  });
  const out = (await routeOf("config.schema", { settings: () => ({ mod }) })()) as {
    groups: { name: string; fields: { key: string; label: string; default: unknown; needsRestart: boolean; schema: Record<string, unknown> }[] }[];
  };
  expect(out.groups.map((g) => g.name)).toEqual(["general", "keyboard", "appearance", "links", "mod"]);
  const port = out.groups[0]!.fields.find((f) => f.key === "general.port")!;
  expect(port).toMatchObject({ label: "Port", default: 27610, needsRestart: true });
  expect(port.schema.type).toBe("integer");
  const fields = out.groups.find((g) => g.name === "mod")!.fields;
  expect(fields.map((f) => f.key)).toEqual(["mod.size", "mod.inner.on"]);
  expect(fields[0]).toMatchObject({ label: "Size", default: 3, needsRestart: true });
  expect(fields[1]).toMatchObject({ default: true, needsRestart: false });
});

test("the core module serves projects.list from the store", async () => {
  const call = routeOf("projects.list", { ctx: { stores: { projects: { list: async () => [] } } } });
  expect(await call()).toEqual({ projects: [] });
});

test("the navigate topic is a core topic", () => {
  expect(coreTopics.map((t) => t.name)).toContain("navigate");
});

test("app.quit uses the host quit when set and answers its result", async () => {
  const yes = quitRoute({ quit: async () => true });
  expect(await yes.call()).toEqual({ quitting: true });
  expect(yes.timers).toEqual([]);
  expect(yes.exits).toEqual([]);

  const no = quitRoute({ quit: async () => false });
  expect(await no.call()).toEqual({ quitting: false });
});
