import type { DashboardSource, PanelKind, SourceCtx } from "../types";
import { add, fresh, localDay, parsePeople, remove, rename, reset, toggle, toView, type MeetingData, type Person } from "./model";

const str = (payload: unknown, key: string): string => {
  const v = ((payload ?? {}) as Record<string, unknown>)[key];
  return typeof v === "string" ? v : "";
};

function load(ctx: SourceCtx): Person[] {
  const rows = ctx.db.all<{ name: string; spoken_day: string | null }>("SELECT name, spoken_day FROM meeting ORDER BY position");
  return parsePeople(rows.map((r) => ({ name: r.name, day: r.spoken_day })));
}

/** One transaction: read, drop stale marks, apply, write the whole table. */
function edit(ctx: SourceCtx, fn: (people: Person[], today: string) => Person[]): MeetingData {
  const today = localDay(ctx.now());
  return ctx.db.transaction(() => {
    const next = fn(fresh(load(ctx), today), today);
    ctx.db.run("DELETE FROM meeting");
    next.forEach((p, i) => ctx.db.run("INSERT INTO meeting (position, name, spoken_day) VALUES (?, ?, ?)", [i, p.name, p.day]));
    return toView(next, today);
  });
}

export const meetingSource: DashboardSource = {
  id: "meeting",
  fields: [],
  ttl: 60_000,
  fetch: async (_config, ctx) => toView(load(ctx), localDay(ctx.now())),
  actions: {
    toggle: (p, _c, ctx) => edit(ctx, (people, today) => toggle(people, str(p, "name"), today)),
    add: (p, _c, ctx) => edit(ctx, (people) => add(people, str(p, "name"))),
    rename: (p, _c, ctx) => edit(ctx, (people) => rename(people, str(p, "from"), str(p, "to"))),
    remove: (p, _c, ctx) => edit(ctx, (people) => remove(people, str(p, "name"))),
    reset: (_p, _c, ctx) => edit(ctx, (people) => reset(people)),
  },
};

export const meetingKind: PanelKind = {
  id: "meeting",
  category: "daily",
  size: { w: 6, h: 10, minW: 2, minH: 4 },
  fields: [],
  source: "meeting",
  pauseOffscreen: false,
  allowMultiple: false,
};
