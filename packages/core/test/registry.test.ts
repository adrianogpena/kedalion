import { expect, test } from "bun:test";
import { route, tool, topic } from "@kedalion/contract";
import { z } from "../../contract/node_modules/zod";
import { buildManifest, checkManifest, createRegistry, defineModule, renderClient } from "../src/registry";

const r1 = route({ id: "a.one", input: z.object({}), output: z.null() });
const t1 = topic("a.events", z.number());
const read = tool({ name: "a_read", title: "Read", description: "d", input: z.object({}), annotations: { readOnlyHint: true }, handler: () => null });
const write = tool({ name: "a_write", title: "Write", description: "d", input: z.object({}), annotations: { readOnlyHint: false }, handler: () => null });

const mod = () =>
  defineModule({ id: "a", routes: [{ def: r1, handler: () => null }], topics: [t1], tools: [read, write] });

test("assembles routes, topics, tools and migrations", () => {
  const reg = createRegistry([mod(), defineModule({ id: "b", migrations: [{ owner: "data", up: () => {} }] })]);
  expect(reg.routes.length).toBe(1);
  expect(reg.topics.map((t) => t.name)).toContain("a.events");
  expect(reg.topics.map((t) => t.name)).toContain("toast");
  expect(reg.tools.length).toBe(2);
  expect(reg.migrations.length).toBe(1);
});

test("duplicates are startup errors", () => {
  expect(() => createRegistry([mod(), mod()])).toThrow("Duplicate module id a");
  const other = (id: string, over: object) => defineModule({ id, ...over });
  expect(() => createRegistry([mod(), other("b", { routes: [{ def: r1, handler: () => null }] })])).toThrow("Duplicate route id a.one");
  expect(() => createRegistry([mod(), other("b", { topics: [t1] })])).toThrow("Duplicate topic a.events");
  expect(() => createRegistry([mod(), other("b", { tools: [read] })])).toThrow("Duplicate tool a_read");
  expect(() => createRegistry([other("b", { topics: [topic("toast", z.any())] })])).toThrow("Duplicate topic toast");
});

test("defineModule rejects a bad id and a tool without a readOnlyHint decision", () => {
  expect(() => defineModule({ id: "Bad Id" })).toThrow("Invalid module id");
  const bad = { ...read, annotations: {} } as unknown as typeof read;
  expect(() => defineModule({ id: "x", tools: [bad] })).toThrow("readOnlyHint");
});

test("the generated list check passes for a fresh list and names what is missing", () => {
  const manifest = buildManifest(createRegistry([mod()]));
  const fresh = renderClient(manifest);
  expect(checkManifest(manifest, fresh)).toEqual([]);

  const noTool = fresh.replace(/ {2}\{ name: "a_write".*\n/, "");
  expect(checkManifest(manifest, noTool)).toEqual(["tool a_write (readOnlyHint false) is missing from the generated client list"]);

  const noTopic = fresh.replace('  "a.events",\n', "");
  expect(checkManifest(manifest, noTopic)).toEqual(["topic a.events is missing from the generated client list"]);

  const noRoute = fresh.replace('  "a.one",\n', "");
  expect(checkManifest(manifest, noRoute)).toEqual(["route a.one is missing from the generated client list"]);

  const flipped = fresh.replace('"a_read", readOnlyHint: true', '"a_read", readOnlyHint: false');
  expect(checkManifest(manifest, flipped).length).toBe(1);

  expect(checkManifest(manifest, `// old\n${fresh}`)[0]).toContain("out of date");
});

test("a tool without a readOnlyHint decision fails the check", () => {
  const manifest = { routes: [], topics: [], tools: [{ name: "x", readOnlyHint: undefined }] };
  expect(checkManifest(manifest, renderClient(manifest))).toEqual(["tool x has no readOnlyHint decision"]);
});
