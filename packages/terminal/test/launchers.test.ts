import { describe, expect, test } from "bun:test";
import { collectLaunchers, isUuid, launchers, type Launcher } from "../src/launchers";

const echo: Launcher<string> = {
  label: "Echo",
  parse: (a) => (isUuid((a as { id?: unknown })?.id) ? (a as { id: string }).id : null),
  command: (id, ctx) => ["tool", id, ...ctx.shell.slice(0, 1)],
  env: (id) => ({ ID: id }),
  meta: (id) => ({ id }),
};
const uuid = "123e4567-e89b-12d3-a456-426614174000";

describe("launchers", () => {
  const l = launchers({ echo, off: { ...echo, label: "Off", available: () => false } });

  test("resolves a valid kind with parsed args", () => {
    expect(l.resolve("echo", { id: uuid }, { shell: ["sh"] })).toEqual({
      cmd: ["tool", uuid, "sh"],
      env: { ID: uuid },
      label: "Echo",
      meta: { id: uuid },
      launcher: "echo",
    });
  });

  test("unknown, unavailable, invalid args or a bad id give null", () => {
    expect(l.resolve("nope", { id: uuid }, { shell: [] })).toBeNull();
    expect(l.resolve("off", { id: uuid }, { shell: [] })).toBeNull();
    expect(l.resolve("echo", { id: "--flag" }, { shell: [] })).toBeNull();
    expect(l.resolve("../x", {}, { shell: [] })).toBeNull();
  });

  test("an empty or non-string argv is rejected", () => {
    expect(launchers({ a: { ...echo, command: () => [] } }).resolve("a", { id: uuid }, { shell: [] })).toBeNull();
    expect(launchers({ a: { ...echo, command: () => [1 as never] } }).resolve("a", { id: uuid }, { shell: [] })).toBeNull();
  });

  test("lists only available launchers; a bad id throws", () => {
    expect(l.list()).toEqual([{ id: "echo", label: "Echo" }]);
    expect(() => launchers({ "Bad Id": echo })).toThrow();
  });
});

describe("collectLaunchers", () => {
  test("keeps valid entries from the modules", () => {
    const c = collectLaunchers([
      { launchers: [{ kind: "echo", launcher: echo }, { kind: "BAD", launcher: echo }, { kind: "x" }, 5, null] },
      { launchers: [{ kind: "echo", launcher: { ...echo, label: "Second" } }] },
      {},
    ]);
    expect(c.list()).toEqual([{ id: "echo", label: "Echo" }]);
  });
});
