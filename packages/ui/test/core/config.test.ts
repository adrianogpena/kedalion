import { afterEach, beforeEach, expect, test } from "bun:test";
import { config, configError, patchFor, reloadConfig, saveSetting, schema, setting } from "../../src/core/config";
import { connection } from "../../src/core/internal";
import { RpcError } from "../../src/core/rpc";
import { fakeFetch, json, restoreFetch, stubBrowser } from "./fakes";

const gate = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

beforeEach(() => {
  stubBrowser("http://127.0.0.1:27610/");
  connection.set("connecting");
  config.set({});
  schema.set({ groups: [] });
});
afterEach(() => restoreFetch());

test("setting reads nested values and falls back to the schema default", () => {
  schema.set({ groups: [{ name: "Appearance", fields: [{ key: "appearance.depth", label: "Depth", default: "auto", needsRestart: false, schema: {} }] }] });
  config.set({ appearance: { menuLabels: true } });
  expect(setting<boolean>("appearance.menuLabels")).toBe(true);
  expect(setting<string>("appearance.depth")).toBe("auto");
  expect(setting("nothing.here")).toBeUndefined();
});

test("reloadConfig stores the config and its error text", async () => {
  fakeFetch(() => json(200, { config: { a: 1 }, error: "bad line" }));
  await reloadConfig();
  expect(config.get()).toEqual({ a: 1 });
  expect(configError.get()).toBe("bad line");
});

test("a rejected save does not reload while a newer save runs", async () => {
  const first = gate<Response>();
  const second = gate<Response>();
  const queue = [first, second];
  const f = fakeFetch((call) => {
    if (call.path === "/api/config.patch") return queue.shift()!.promise;
    return json(200, { config: { a: "reloaded" } });
  });
  const p1 = saveSetting({ a: 2 });
  const p1Result = p1.catch((e: unknown) => e);
  const p2 = saveSetting({ a: 3 });
  first.resolve(json(400, { kind: "invalid", code: "badRequest", message: "No.", detail: null, params: {} }));
  expect(await p1Result).toBeInstanceOf(RpcError);
  expect(f.calls.some((c) => c.path === "/api/config.get")).toBe(false);
  second.resolve(json(200, { config: { a: 3 } }));
  await p2;
  expect(config.get()).toEqual({ a: 3 });
});

test("a rejected latest save reloads the stored value", async () => {
  fakeFetch((call) => {
    if (call.path === "/api/config.patch") return json(400, { kind: "invalid", code: "badRequest", message: "No.", detail: null, params: {} });
    return json(200, { config: { a: 1 } });
  });
  config.set({ a: 1 });
  await expect(saveSetting({ a: 9 })).rejects.toBeInstanceOf(RpcError);
  expect(config.get()).toEqual({ a: 1 });
});

test("a dotted key inside a group is read and patched as one key", () => {
  config.set({ explorer: { "markdown.toc": false } });
  expect(setting<boolean>("explorer.markdown.toc")).toBe(false);
  expect(patchFor("explorer.markdown.toc", true)).toEqual({ explorer: { "markdown.toc": true } });
  config.set({});
});
