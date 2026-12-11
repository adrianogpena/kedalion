import { beforeEach, describe, expect, test } from "bun:test";
import { clearIcsCache, ICS_MAX_BYTES } from "../../src/calendar/load";
import { calendarKinds, calendarSources } from "../../src/ext/g16";
import { createTestSourceCtx } from "../../src/testing";

const ICS = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261211", "SUMMARY:Today", "END:VEVENT", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261203", "SUMMARY:Earlier", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const NOW = new Date(2026, 11, 11, 12, 0, 0).getTime();

const source = (id: string) => calendarSources().find((s) => s.id === id)!;
const ics = () => new Response(ICS, { headers: { "content-type": "text/calendar" } });

beforeEach(() => clearIcsCache());

describe("calendar sources", () => {
  test("calendar loads from the 1st of the month for 62 days; webcal becomes https", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW, fetch: ics });
    const data = await source("calendar").fetch!({ icsUrl: "webcal://cal.test/a.ics" }, ctx);
    expect(ctx.requests[0]!.url).toBe("https://cal.test/a.ics");
    expect(data.from).toBe("2026-12-01");
    expect(data.days).toBe(62);
    expect(data.events.map((e: { summary: string }) => e.summary)).toEqual(["Earlier", "Today"]);
  });

  test("agenda starts at the current day", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW, fetch: ics });
    const data = await source("agenda").fetch!({ icsUrl: "https://cal.test/a.ics", days: 7 }, ctx);
    expect(data.from).toBe("2026-12-11");
    expect(data.events.map((e: { summary: string }) => e.summary)).toEqual(["Today"]);
  });

  test("an empty icsUrl gives no events and no request", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW });
    expect((await source("calendar").fetch!({ icsUrl: " " }, ctx)).events).toEqual([]);
    expect(await source("calendar-ics").actions!.events!({ icsUrl: "" }, {}, ctx)).toEqual({ events: [] });
    expect(ctx.requests).toHaveLength(0);
  });

  test("calendar-ics events takes the window from the payload", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW, fetch: ics });
    const out = (await source("calendar-ics").actions!.events!({ icsUrl: "https://cal.test/a.ics", from: "2026-12-01", days: 5 }, {}, ctx)) as { events: unknown[] };
    expect(out.events).toHaveLength(1);
  });

  test("the text is cached per URL for 5 minutes; a manual refresh skips it", async () => {
    let t = NOW;
    const ctx = createTestSourceCtx({ now: () => t, fetch: ics });
    const cfg = { icsUrl: "https://cal.test/a.ics" };
    await source("calendar").fetch!(cfg, ctx);
    t += 4 * 60_000;
    await source("calendar").fetch!(cfg, ctx);
    expect(ctx.requests).toHaveLength(1);
    await source("calendar").fetch!(cfg, { ...ctx, manual: true });
    expect(ctx.requests).toHaveLength(2);
    t += 6 * 60_000;
    await source("calendar").fetch!(cfg, ctx);
    expect(ctx.requests).toHaveLength(3);
    await source("calendar").fetch!({ icsUrl: "https://cal.test/b.ics" }, ctx);
    expect(ctx.requests).toHaveLength(4);
  });

  test("a non-http address is refused", async () => {
    const ctx = createTestSourceCtx({ now: () => NOW, fetch: ics });
    await expect(source("calendar").fetch!({ icsUrl: "ftp://cal.test/a.ics" }, ctx)).rejects.toThrow("The calendar URL is not valid");
    await expect(source("calendar").fetch!({ icsUrl: "not a url" }, ctx)).rejects.toThrow("The calendar URL is not valid");
    expect(ctx.requests).toHaveLength(0);
  });

  test("a file over 5 MB is refused, declared or read", async () => {
    const declared = createTestSourceCtx({ now: () => NOW, fetch: () => new Response("x", { headers: { "content-length": String(ICS_MAX_BYTES + 1) } }) });
    await expect(source("calendar").fetch!({ icsUrl: "https://cal.test/big.ics" }, declared)).rejects.toThrow("The calendar file is too large");
    const read = createTestSourceCtx({ now: () => NOW, fetch: () => new Response("x".repeat(ICS_MAX_BYTES + 10)) });
    await expect(source("calendar").fetch!({ icsUrl: "https://cal.test/big2.ics" }, read)).rejects.toThrow("The calendar file is too large");
  });

  test("the intervals are 10 minutes", () => {
    expect(source("calendar").ttl).toBe(600_000);
    expect(source("agenda").ttl).toBe(600_000);
    expect(source("calendar-ics").fetch).toBeUndefined();
  });
});

describe("countdowns add", () => {
  const add = (config: unknown, payload: unknown) => source("countdowns").actions!.add!(payload, config, createTestSourceCtx());

  test("appends a line with and without a label", () => {
    expect(add({ items: "" }, { date: "2026-12-25", label: "Christmas" })).toEqual({ items: "2026-12-25 | Christmas" });
    expect(add({ items: "2026-01-01 | A" }, { date: "2026-12-25" })).toEqual({ items: "2026-01-01 | A\n2026-12-25" });
    expect(add({ items: "2026-01-01 | A\n" }, { date: "2026-12-25", label: " B " })).toEqual({ items: "2026-01-01 | A\n2026-12-25 | B" });
  });

  test("an invalid or missing date leaves the items unchanged", () => {
    expect(add({ items: "2026-01-01 | A" }, { date: "2026-02-30", label: "x" })).toEqual({ items: "2026-01-01 | A" });
    expect(add({ items: "" }, {})).toEqual({ items: "" });
    expect(add({}, null)).toEqual({ items: "" });
  });
});

describe("kinds", () => {
  test("calendar group kinds and the formatters", () => {
    const kinds = calendarKinds();
    expect(kinds.map((k) => k.id).sort()).toEqual(["agenda", "calendar", "clock", "countdowns", "formatters", "sprint"]);
    const by = (id: string) => kinds.find((k) => k.id === id)!;
    expect(by("clock").pauseOffscreen).toBe(false);
    expect(by("calendar").size).toEqual({ w: 6, h: 18, minW: 2, minH: 10 });
    expect(by("formatters").size).toEqual({ w: 8, h: 16, minW: 2, minH: 8 });
    expect(by("formatters").fields).toEqual([]);
    expect(by("calendar").source).toBe("calendar");
    expect(by("agenda").source).toBe("agenda");
    expect(by("sprint").source).toBeUndefined();
    expect(by("sprint").fields.find((f) => f.key === "namePattern")?.default).toBe("Sprint {n}");
  });
});
