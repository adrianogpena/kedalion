import { describe, expect, test } from "bun:test";
import { dashboardMigrations } from "../../src/base/migration";
import { add, localDay, parsePeople, remove, rename, reset, sortedNames, toggle, type Person } from "../../src/meeting/model";
import { meetingKind, meetingSource } from "../../src/meeting/sources";
import { createTestSourceCtx } from "../../src/testing";

const base: Person[] = [
  { name: "Ana", day: "2026-01-01" },
  { name: "Bruno", day: "" },
];

describe("meeting model", () => {
  test("parsePeople cleans input", () => {
    const p = parsePeople([{ name: " Ana ", day: "2026-01-01" }, { name: "ana", day: "" }, { name: 3, day: "" }, { name: "Bo", day: "bad" }]);
    expect(p).toEqual([{ name: "Ana", day: "2026-01-01" }, { name: "Bo", day: "" }]);
  });

  test("localDay uses local time", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05");
  });

  test("toggle, add, rename, remove, reset", () => {
    expect(toggle(base, "Bruno", "2026-01-01")[1]!.day).toBe("2026-01-01");
    expect(toggle(base, "Ana", "2026-01-01")[0]!.day).toBe("");
    expect(toggle(base, "Nope", "2026-01-01")).toBe(base);
    expect(add(base, "  Carla ").map((p) => p.name)).toEqual(["Ana", "Bruno", "Carla"]);
    expect(add(base, "ANA")).toBe(base);
    expect(add(base, "   ")).toBe(base);
    expect(add(base, "x".repeat(61))).toBe(base);
    const full = Array.from({ length: 50 }, (_, i) => ({ name: `n${i}`, day: "" }));
    expect(add(full, "extra")).toBe(full);
    expect(rename(base, "Ana", "Anna")[0]).toEqual({ name: "Anna", day: "2026-01-01" });
    expect(rename(base, "Ana", "bruno")).toBe(base);
    expect(remove(base, "Ana")).toEqual([{ name: "Bruno", day: "" }]);
    expect(reset(base).every((p) => p.day === "")).toBe(true);
  });

  test("sortedNames is case-insensitive", () => {
    expect(sortedNames([{ name: "carla" }, { name: "Bruno" }, { name: "Ana" }]).map((p) => p.name)).toEqual(["Ana", "Bruno", "carla"]);
  });
});

describe("meeting source", () => {
  const setup = (now: { t: number }) => createTestSourceCtx({ now: () => now.t, migrate: (db) => dashboardMigrations()[0]!.up(db) });
  const act = (name: string, ctx: ReturnType<typeof setup>, payload?: unknown) => meetingSource.actions![name]!(payload, {}, ctx) as { people: { name: string; spoken: boolean }[] };

  test("kind", () => {
    expect(meetingKind).toMatchObject({ pauseOffscreen: false, allowMultiple: false, size: { w: 6, h: 10, minW: 2, minH: 4 } });
    expect(meetingSource.ttl).toBe(60_000);
  });

  test("actions return sorted data; spoken resets the next day", async () => {
    const now = { t: new Date(2026, 0, 5, 10).getTime() };
    const ctx = setup(now);
    act("add", ctx, { name: "Bruno" });
    act("add", ctx, { name: "ana" });
    act("add", ctx, { name: "BRUNO" });
    expect(act("toggle", ctx, { name: "Bruno" }).people).toEqual([{ name: "ana", spoken: false }, { name: "Bruno", spoken: true }]);
    expect(((await meetingSource.fetch!({}, ctx)) as { people: unknown[] }).people).toHaveLength(2);
    now.t = new Date(2026, 0, 6, 9).getTime();
    expect(((await meetingSource.fetch!({}, ctx)) as ReturnType<typeof act>).people.every((p) => !p.spoken)).toBe(true);
    expect(act("rename", ctx, { from: "Bruno", to: "Bru" }).people.map((p) => p.name)).toEqual(["ana", "Bru"]);
    expect(act("remove", ctx, { name: "ana" }).people).toEqual([{ name: "Bru", spoken: false }]);
    expect(act("toggle", ctx, {}).people).toHaveLength(1);
    act("toggle", ctx, { name: "Bru" });
    expect(act("reset", ctx).people[0]!.spoken).toBe(false);
  });
});
