import { afterEach, beforeAll, expect, test } from "bun:test";
import { provide } from "../../../ui/src/core/services";
import { useDom } from "../../../ui/test/dom";
import { waitFor } from "../../../ui/test/core/fakes";
import { deps, type FocusState } from "../../src/panels/daily/clock";
import { focusPanel, restoreFocus } from "../../src/panels/daily/focus";
import { meetingPanel } from "../../src/panels/daily/meeting";
import { scratchpadPanel } from "../../src/panels/daily/scratchpad";
import { snippetsPanel } from "../../src/panels/daily/snippets";
import { todoPanel } from "../../src/panels/daily/todo";
import { fxPanel, fxSide, fxSummary } from "../../src/panels/feeds/fx";
import { ageText, rssPanel } from "../../src/panels/feeds/rss";
import { weatherPanel } from "../../src/panels/feeds/weather";
import { registerFeedsDailyPanels } from "../../src/ext/g8";
import { panelRenderer, sideRenderer } from "../../src/registry";
import type { PanelCtx, PanelRenderer, SideCtx } from "../../src/types";

useDom();

const notices: string[] = [];
let confirmed = true;

beforeAll(() => {
  provide("ask", { confirm: async () => ({ ok: confirmed }), file: async () => undefined });
  provide("notify", { toast: () => {}, notice: (t) => void notices.push(t), errorBar: () => {} });
});

interface Calls {
  acts: { action: string; payload: unknown; source?: string }[];
  sides: { type: string; arg: unknown }[];
  saved: Record<string, unknown>[];
  refreshes: number;
}

function fakeCtx(config: Record<string, unknown>, reply: (action: string) => unknown = () => undefined): { ctx: PanelCtx; calls: Calls } {
  const calls: Calls = { acts: [], sides: [], saved: [], refreshes: 0 };
  const ctx = {
    config,
    act: async (action: string, payload?: unknown, source?: string) => {
      calls.acts.push({ action, payload, source });
      return reply(action);
    },
    refresh: async () => void calls.refreshes++,
    saveConfig: async (p: Record<string, unknown>) => void calls.saved.push(p),
    openSide: (type: string, arg: unknown) => void calls.sides.push({ type, arg }),
    setCount: () => {},
  } as unknown as PanelCtx;
  return { ctx, calls };
}

function mount(r: PanelRenderer, ctx: PanelCtx, data?: unknown) {
  const body = document.createElement("div");
  document.body.append(body);
  const handle = r.mount(body, ctx);
  if (data !== undefined) handle.update(data, undefined);
  return { body, handle };
}

const click = (el: Element | null | undefined): void => void (el as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
const submit = (form: Element | null): void => void form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

afterEach(() => {
  document.body.replaceChildren();
  notices.length = 0;
  confirmed = true;
});

test("registers every kind and the fx side", () => {
  const off = registerFeedsDailyPanels();
  for (const k of ["weather", "rss", "exchange-rate", "meeting", "todo", "scratchpad", "snippets", "focus-timer"]) expect(panelRenderer(k)?.kind).toBe(k);
  expect(sideRenderer("fx")?.type).toBe("fx");
  off();
  expect(panelRenderer("todo")).toBeUndefined();
});

const weather = {
  found: true,
  place: "Ghent, Belgium",
  units: "metric",
  now: { temp: 7, feels: 4, humidity: 82, wind: 18, code: 61, isDay: true },
  hourly: Array.from({ length: 12 }, (_, i) => ({ time: `2026-12-11T${String(i).padStart(2, "0")}:00`, temp: 7, code: 3 })),
  daily: [
    { date: "2026-12-11", max: 8, min: 3, code: 61 },
    { date: "2026-12-12", max: 6, min: 2, code: 3 },
  ],
};

test("weather renders now, hourly and daily; hint without a location", () => {
  const { body } = mount(weatherPanel, fakeCtx({ location: "Ghent", show: ["now", "hourly", "daily"], days: 5, layout: "full" }).ctx, weather);
  expect(body.textContent).toContain("7°C");
  expect(body.textContent).toContain("Ghent, Belgium");
  expect(body.querySelectorAll(".fd-hours .fd-tile")).toHaveLength(12);
  expect(body.querySelectorAll(".fd-tilegrid .fd-tile")).toHaveLength(2);
  expect(mount(weatherPanel, fakeCtx({ location: "" }).ctx, weather).body.textContent).toContain("Set a location");
  expect(mount(weatherPanel, fakeCtx({ location: "Zzz" }).ctx, { ...weather, found: false }).body.textContent).toContain("Place not found");
});

test("rss renders items with source and age, links carry data-url", () => {
  const now = Date.now();
  const items = [{ title: "Postgres 17.2", link: "https://n.test/pg", date: now - 40 * 60_000, summary: "Fixes", source: "DB Weekly" }];
  const { body } = mount(rssPanel, fakeCtx({ urls: "https://n.test/feed", max: 20, showSource: true, showSummary: true }).ctx, items);
  expect(body.querySelector("a")?.getAttribute("data-url")).toBe("https://n.test/pg");
  expect(body.textContent).toContain("DB Weekly");
  expect(body.textContent).toContain("Fixes");
  expect(ageText(now - 5 * 3600_000, now)).toBe("5 h");
  expect(mount(rssPanel, fakeCtx({ urls: "" }).ctx, items).body.textContent).toContain("No feeds");
});

test("exchange rate shows rate and change, switch pair saves config, history opens the side", () => {
  const data = { base: "USD", quote: "EUR", dates: ["a", "b", "c"], values: [0.9, 0.92, 0.95], live: true, tracked: [{ base: "USD", quote: "GBP", dates: ["a"], values: [0.8], live: false }] };
  expect(fxSummary(data.values)?.change).toBeCloseTo(0.05);
  const { ctx, calls } = fakeCtx({ base: "USD", quote: "EUR", days: 30 });
  const { body } = mount(fxPanel, ctx, data);
  expect(body.textContent).toContain("0.9500");
  expect(body.textContent).toContain("+0.0500");
  expect(body.textContent).toContain("USD/GBP");
  click(body.querySelector('[data-act="fx-switch"]'));
  expect(calls.saved).toEqual([{ base: "EUR", quote: "USD" }]);
  click(body.querySelector('[data-act="fx-history"]'));
  expect(calls.sides[0]?.type).toBe("fx");
  expect(mount(fxPanel, fakeCtx({ base: "USD", quote: "" }).ctx, data).body.textContent).toContain("Choose a currency");
});

test("fx side lists the history newest first", async () => {
  const el = document.createElement("div");
  const acts: string[][] = [];
  const ctx: SideCtx = {
    act: async (source, action) => {
      acts.push([source, action]);
      return { updates: [{ at: "2026-12-09T10:00:00", value: 0.9, change: 0, percent: 0 }, { at: "2026-12-10T10:00:00", value: 0.95, change: 0.05, percent: 5.5, live: true }], dates: [], values: [] };
    },
    config: {},
    setTitle: () => {},
    close: () => {},
  };
  const side = fxSide.mount(el, {}, ctx);
  await waitFor(() => el.querySelectorAll("tbody tr").length === 2);
  expect(acts).toEqual([["exchange-rate", "history"]]);
  expect(el.querySelector("tbody tr td.fd-num")?.textContent).toBe("0.9500");
  side.destroy();
});

test("meeting toggles, adds, renames, removes and resets", async () => {
  const data = { people: [{ name: "bram", spoken: false }, { name: "Ana", spoken: true }] };
  const { ctx, calls } = fakeCtx({}, () => data);
  const { body } = mount(meetingPanel, ctx, data);
  expect([...body.querySelectorAll(".fd-chip[data-name]")].map((c) => c.getAttribute("data-name"))).toEqual(["Ana", "bram"]);
  click(body.querySelector('[data-name="bram"]'));
  const input = body.querySelector("input[name=name]") as HTMLInputElement;
  input.value = " Chen ";
  submit(body.querySelector("form"));
  click(body.querySelector('[data-act="mt-remove"]'));
  const buttons = [...body.querySelectorAll("form .nc-btn")] as HTMLElement[];
  click(buttons.find((b) => b.textContent === "Reset"));
  body.querySelector('[data-name="bram"]')?.dispatchEvent(new Event("dblclick", { bubbles: true }));
  const edit = body.querySelector(".fd-chip-edit input") as HTMLInputElement;
  edit.value = "Bram B";
  submit(body.querySelector(".fd-chip-edit"));
  await waitFor(() => calls.acts.length === 5);
  expect(calls.acts.map((a) => [a.action, a.payload])).toEqual([
    ["toggle", { name: "bram" }],
    ["add", { name: "Chen" }],
    ["remove", { name: "Ana" }],
    ["reset", {}],
    ["rename", { from: "bram", to: "Bram B" }],
  ]);
});

test("todo add, toggle, edit and remove call the right action", async () => {
  const data = { items: [{ id: "l1", text: "Review", done: false }, { id: "l2", text: "Book", done: true }], remote: false };
  const { ctx, calls } = fakeCtx({}, () => data);
  const { body } = mount(todoPanel, ctx, data);
  (body.querySelector("input[name=text]") as HTMLInputElement).value = "New task";
  submit(body.querySelector("form"));
  const boxes = body.querySelectorAll('input[type="checkbox"]');
  boxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));
  body.querySelector('[data-act="todo-edit"]')?.dispatchEvent(new Event("dblclick", { bubbles: true }));
  (body.querySelector(".fd-title input") as HTMLInputElement).value = "Review PRJ";
  submit(body.querySelector("form.fd-title"));
  click(body.querySelector('[data-act="todo-del"]'));
  await waitFor(() => calls.acts.length === 4);
  expect(calls.acts.map((a) => [a.action, a.payload])).toEqual([
    ["add", { text: "New task" }],
    ["toggle", { id: "l2", done: true }],
    ["edit", { id: "l1", text: "Review PRJ" }],
    ["remove", { id: "l1" }],
  ]);
  expect(body.querySelector(".fd-title.is-done")?.textContent).toBe("Book");
});

test("todo from Todoist shows chips and asks before removing", async () => {
  const data = { items: [{ id: "r1", text: "Send", done: false, due: "Today", priority: 4, project: "Admin" }], remote: true };
  const { ctx, calls } = fakeCtx({ filter: "today" }, () => data);
  const { body } = mount(todoPanel, ctx, data);
  expect(body.textContent).toContain("p1");
  expect(body.textContent).toContain("Todoist · filter: today");
  confirmed = false;
  click(body.querySelector('[data-act="todo-del"]'));
  await new Promise((r) => setTimeout(r, 5));
  expect(calls.acts).toHaveLength(0);
  confirmed = true;
  click(body.querySelector('[data-act="todo-del"]'));
  await waitFor(() => calls.acts.length === 1);
  expect(calls.acts[0]).toMatchObject({ action: "remove", payload: { id: "r1" } });
});

test("snippets add, edit, remove and copy", async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void written.push(t) }, configurable: true });
  const data = { items: [{ id: "s1", label: "Standup", text: "Yesterday\nToday" }] };
  const { ctx, calls } = fakeCtx({}, () => data);
  const { body } = mount(snippetsPanel, ctx, data);
  click(body.querySelector('[data-act="sn-copy"]'));
  await waitFor(() => written.length === 1);
  expect(written[0]).toBe("Yesterday\nToday");
  expect(notices).toEqual(["Copied"]);
  (body.querySelector("input[name=label]") as HTMLInputElement).value = "PR";
  (body.querySelector("textarea[name=text]") as HTMLTextAreaElement).value = "## What";
  submit(body.querySelector("form"));
  click(body.querySelector('[data-act="sn-edit"]'));
  const form = body.querySelector("form.fd-editrow") as HTMLFormElement;
  (form.querySelector("input") as HTMLInputElement).value = "Daily";
  submit(form);
  click(body.querySelector('[data-act="sn-remove"]'));
  await waitFor(() => calls.acts.length === 3);
  expect(calls.acts.map((a) => [a.action, a.payload])).toEqual([
    ["add", { label: "PR", text: "## What" }],
    ["edit", { id: "s1", label: "Daily", text: "Yesterday\nToday" }],
    ["remove", { id: "s1" }],
  ]);
});

interface Timer {
  at: number;
  fn: () => void;
  every?: number;
  id: number;
}

function fakeClock() {
  let now = 1_000_000;
  let next = 1;
  const timers: Timer[] = [];
  const saved: FocusState[] = [];
  const orig = { ...deps };
  Object.assign(deps, {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (id: unknown) => void timers.splice(0, timers.length, ...timers.filter((t) => t.id !== id)),
    setInterval: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: now + ms, fn, every: ms, id });
      return id;
    },
    clearInterval: (id: unknown) => void timers.splice(0, timers.length, ...timers.filter((t) => t.id !== id)),
    loadFocus: async () => undefined,
    saveFocus: async (s: FocusState) => void saved.push({ ...s }),
  });
  return {
    saved,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        if (due.every) due.at += due.every;
        else timers.splice(timers.indexOf(due), 1);
        due.fn();
      }
      now = end;
    },
    restore: () => void Object.assign(deps, orig),
  };
}

test("scratchpad saves once after typing stops", async () => {
  const clock = fakeClock();
  try {
    const { ctx, calls } = fakeCtx({}, () => ({ text: "x" }));
    const { body } = mount(scratchpadPanel, ctx, { text: "start" });
    const area = body.querySelector("textarea") as HTMLTextAreaElement;
    expect(area.value).toBe("start");
    for (const v of ["a", "ab", "abc"]) {
      area.value = v;
      area.dispatchEvent(new Event("input", { bubbles: true }));
      clock.advance(300);
    }
    expect(calls.acts).toHaveLength(0);
    clock.advance(600);
    await waitFor(() => calls.acts.length === 1);
    expect(calls.acts[0]).toMatchObject({ action: "save", payload: { text: "abc" } });
    clock.advance(5000);
    expect(calls.acts).toHaveLength(1);
  } finally {
    clock.restore();
  }
});

test("focus timer counts down, persists, and calls done once at zero", async () => {
  const clock = fakeClock();
  try {
    const { ctx, calls } = fakeCtx({});
    const { body } = mount(focusPanel, ctx);
    const read = (): string => body.querySelector("[data-ft-read]")?.textContent ?? "";
    expect(read()).toBe("25:00");
    click([...body.querySelectorAll('[data-act="ft-preset"]')].find((b) => b.textContent === "5 min"));
    expect(read()).toBe("05:00");
    click(body.querySelector('[data-act="ft-start"]'));
    clock.advance(60_000);
    expect(read()).toBe("04:00");
    expect(calls.acts).toHaveLength(0);
    clock.advance(239_000);
    expect(read()).toBe("00:01");
    clock.advance(1000);
    expect(read()).toBe("00:00");
    await waitFor(() => calls.acts.length === 1);
    expect(calls.acts[0]).toMatchObject({ action: "done", source: "focus-timer" });
    clock.advance(10_000);
    expect(calls.acts).toHaveLength(1);
    expect(clock.saved.at(-1)).toEqual({ total: 300, left: 0, endsAt: null });
  } finally {
    clock.restore();
  }
});

test("focus timer restored after its end shows 0 without calling done", () => {
  expect(restoreFocus({ total: 300, left: 120, endsAt: 500 }, 1000)).toEqual({ total: 300, left: 0, endsAt: null });
  expect(restoreFocus({ total: 300, left: 120, endsAt: 5000 }, 1000)).toEqual({ total: 300, left: 120, endsAt: 5000 });
  expect(restoreFocus(undefined, 1000)).toEqual({ total: 1500, left: 1500, endsAt: null });
});
