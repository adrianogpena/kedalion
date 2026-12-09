import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, buildConfigSchema } from "@kedalion/contract";
import { createConfigStore, mergePatch, resolvePort, type ConfigValue } from "../src/config-store";

const schema = buildConfigSchema({});
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(initial?: string) {
  const dir = mkdtempSync(join(tmpdir(), "kd-config-"));
  dirs.push(dir);
  const file = join(dir, "config.json");
  if (initial !== undefined) writeFileSync(file, initial);
  const events: { next: ConfigValue; prev: ConfigValue }[] = [];
  const published: unknown[] = [];
  const store = createConfigStore({
    file,
    schema: schema as never,
    writer: { write: (f, v) => writeFileSync(f, JSON.stringify(v)) },
    onChange: (next, prev) => void events.push({ next, prev }),
    publish: (topic, data) => void published.push([topic, data]),
  });
  return { file, store, events, published };
}

const reject = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected a rejection");
};

test("missing file loads defaults and a patch merges over the group", async () => {
  const { store, file, published, events } = setup();
  expect(store.load()).toEqual({ changed: false });
  const next = await store.patch({ general: { port: 30000 } });
  expect((next.general as Record<string, unknown>).port).toBe(30000);
  expect((next.general as Record<string, unknown>).startScreen).toBe("dashboard");
  expect(JSON.parse(readFileSync(file, "utf8")).general.port).toBe(30000);
  expect(published).toEqual([["config", ["general"]]]);
  expect(events).toHaveLength(1);
});

test("strict reject carries the field path and saves nothing", async () => {
  const { store, file } = setup();
  store.load();
  const e = await reject(store.patch({ general: { port: 80 } }));
  expect(e.code).toBe("badConfig");
  expect(e.message.startsWith("general.port: ")).toBe(true);
  expect(e.params.path).toBe("general.port");
  const unknown = await reject(store.patch({ general: { nope: 1 } }));
  expect(unknown.message.startsWith("general.nope: ")).toBe(true);
  expect(existsSync(file)).toBe(false);
});

test("check runs before the parse and a throw rejects the save", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kd-config-"));
  dirs.push(dir);
  const order: string[] = [];
  const store = createConfigStore({
    file: join(dir, "config.json"),
    schema: schema as never,
    writer: { write: () => void order.push("write") },
    check: () => {
      order.push("check");
      throw new AppError("invalid", "nope", "No.");
    },
  });
  store.load();
  expect((await reject(store.patch({ general: { port: 30000 } }))).code).toBe("nope");
  expect(order).toEqual(["check"]);
});

test("a hand edit is merged under the patch and reported as changed", async () => {
  const { store, file, published } = setup(JSON.stringify({ general: { startScreen: "agents" } }));
  store.load();
  writeFileSync(file, JSON.stringify({ general: { startScreen: "agents", logLevel: "debug" } }));
  const next = await store.patch({ keyboard: { chordTimeout: 2000 } });
  expect((next.general as Record<string, unknown>).logLevel).toBe("debug");
  expect(JSON.parse(readFileSync(file, "utf8")).general.logLevel).toBe("debug");
  expect(published).toEqual([["config", ["general", "keyboard"]]]);
});

test("a touch without a content change does not re-read", async () => {
  const { store, file } = setup(JSON.stringify({ general: { startScreen: "agents" } }));
  store.load();
  const t = new Date(Date.now() + 5000);
  utimesSync(file, t, t);
  expect(statSync(file).mtimeMs).toBeGreaterThan(0);
  const next = await store.patch({ keyboard: { chordTimeout: 2000 } });
  expect((next.general as Record<string, unknown>).startScreen).toBe("agents");
});

test("a read failure at start refuses saves until reload succeeds", async () => {
  const { store, file } = setup("{ not json");
  const r = store.load();
  expect(r.error?.startsWith(`config.json could not be read: ${file}: `)).toBe(true);
  expect(store.get().general).toBeDefined();
  expect((await reject(store.patch({ general: { port: 30000 } }))).code).toBe("configUnreadable");
  expect(readFileSync(file, "utf8")).toBe("{ not json");
  expect(store.reload().error).toBeDefined();
  writeFileSync(file, JSON.stringify({ general: { port: 31000 } }));
  expect(store.reload()).toEqual({ changed: true });
  expect(store.readError()).toBeUndefined();
  const next = await store.patch({ general: { port: 32000 } });
  expect((next.general as Record<string, unknown>).port).toBe(32000);
});

test("an unknown key in the file is a read error with its path", () => {
  const { store } = setup(JSON.stringify({ bogus: 1 }));
  expect(store.load().error).toContain("bogus");
});

test("mergePatch replaces values and keybindings whole", () => {
  expect(mergePatch({ a: { x: 1, y: 2 }, keybindings: { k: ["a"] } }, { a: { x: 3 }, keybindings: { j: ["b"] } })).toEqual({
    a: { x: 3, y: 2 },
    keybindings: { j: ["b"] },
  });
});

test("port precedence", () => {
  const config = { general: { port: 28000 } };
  expect(resolvePort({ argv: ["--port", "29000"], env: { KEDALION_PORT: "29500" }, config })).toBe(29000);
  expect(resolvePort({ argv: [], env: { KEDALION_PORT: "29500" }, config })).toBe(29500);
  expect(resolvePort({ argv: [], env: {}, config })).toBe(28000);
  expect(resolvePort({ argv: ["--port", "0"], env: {} })).toBe(27610);
});
