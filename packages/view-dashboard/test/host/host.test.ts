import { afterAll, beforeAll, expect, test } from "bun:test";
import { provide } from "../../../ui/src/core/services";
import { connect, disconnect } from "../../../ui/src/core/socket";
import { FakeWebSocket, fakeFetch, installFakeWebSocket, json, restoreFetch, restoreWebSocket, stubBrowser, waitFor } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { mountDashboard, subscribeSource } from "../../src/ext/g3";
import { COLS, UNDO_MAX, collides, firstFree, pack, place, resizeBox } from "../../src/host/grid";
import { activeLayout, changeBox, emptyState, newModel, undo } from "../../src/host/model";
import { registerPanel } from "../../src/registry";
import type { LayoutState } from "@kedalion/contract/dashboard";
import type { DialogsApi, LayoutItem, PanelCtx, PanelHandle, PanelKind, SourceState } from "../../src/types";

useDom();

const kind = (id: string, size: PanelKind["size"], extra: Partial<PanelKind> = {}): PanelKind => ({ id, category: "misc", size, fields: [], ...extra });
const demo = kind("demo", { w: 4, h: 6, minW: 2, minH: 3 }, { source: "demo-src" });
const plain = kind("plain", { w: 3, h: 4, minW: 2, minH: 2 }, { allowMultiple: false });
const setup = kind("setup", { w: 4, h: 4, minW: 2, minH: 2 }, { source: "need", fields: [{ key: "x", type: "string", default: "" }] });
const kinds = [demo, plain, setup];

const item = (id: string, k: string, x: number, y: number, w: number, h: number, extra: Partial<LayoutItem> = {}): LayoutItem => ({ id, kind: k, x, y, w, h, ...extra });

let stored: LayoutState;
let unreadable = false;
const updates: { id: string; data: unknown; state: SourceState | undefined }[] = [];
const ctxs: Record<string, PanelCtx> = {};
const sideCalls: { type: string; arg: unknown }[] = [];
const notices: string[] = [];
let ioCallback: ((entries: unknown[]) => void) | undefined;

const dialogs: DialogsApi = {
  configure: async () => ({ x: "set" }),
  addPanel: async () => ({ kind: demo, config: { k: 2 } }),
  mountSideHost: () => ({ open: (type, arg) => void sideCalls.push({ type, arg }), close: () => {}, destroy: () => {}, toggle: () => {}, isOpen: () => false, onChange: () => {} }),
};

const last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
const saves = () => fakeCalls().filter((c) => c.path === "/api/dashboard.layouts.save").map((c) => (c.body as { state: LayoutState }).state);
let fakeCalls: () => { path: string; body: unknown }[] = () => [];

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IntersectionObserver = class {
    constructor(cb: (entries: unknown[]) => void) {
      ioCallback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  stubBrowser("http://127.0.0.1:27610/#/dashboard");
  installFakeWebSocket();
  provide("notify", { toast: () => {}, notice: (t) => void notices.push(t), errorBar: () => {} });
  provide("ask", { confirm: async () => ({ ok: true }), file: async () => undefined });
  const f = fakeFetch((call) => {
    const b = call.body as Record<string, unknown> | undefined;
    switch (call.path) {
      case "/api/socket.ticket":
        return json(200, { ticket: "t" });
      case "/api/dashboard.layouts.get":
        return json(200, { state: stored, unreadable });
      case "/api/dashboard.layouts.save":
        return json(200, b!.state);
      case "/api/dashboard.presets.get":
        return json(200, []);
      case "/api/collectors.register": {
        const cfg = b!.config as { k?: number } | undefined;
        return json(200, { key: cfg?.k ? `dk${cfg.k}` : ({ "demo-src": "dk", need: "nk" } as Record<string, string>)[b!.source as string] });
      }
      default:
        return json(200, {});
    }
  });
  fakeCalls = () => f.calls;
  for (const k of ["demo", "setup", "plain"]) {
    registerPanel({
      kind: k,
      mount(_body, ctx): PanelHandle {
        ctxs[`${k}:${ctx.item.id}`] = ctx;
        return { update: (data, state) => void updates.push({ id: ctx.item.id, data, state }), destroy: () => {} };
      },
    });
  }
  disconnect();
  connect();
});

afterAll(() => {
  restoreFetch();
  restoreWebSocket();
});

test("place settles overlaps and firstFree and pack use the first free spot", () => {
  const items = [item("a", "demo", 0, 0, 6, 4), item("b", "demo", 0, 0, 6, 4), item("c", "demo", 0, 9, 4, 2)];
  const pos = place(items, 12);
  expect(pos.a).toEqual({ x: 0, y: 0, w: 6, h: 4 });
  expect(pos.b!.y).toBe(4);
  expect(pos.c!.y).toBe(8);
  expect(firstFree([item("a", "demo", 0, 0, 8, 3)], 6, 2)).toEqual({ x: 0, y: 3 });
  expect(firstFree([item("a", "demo", 0, 0, 6, 3)], 6, 2)).toEqual({ x: 6, y: 0 });
  const packed = pack([{ kind: "demo", w: 6, h: 4 }, { kind: "demo", w: 6, h: 4 }, { kind: "demo", w: 4, h: 2 }]);
  expect(packed.map((i) => [i.id, i.x, i.y])).toEqual([["demo-1", 0, 0], ["demo-2", 6, 0], ["demo-3", 0, 4]]);
  const collapsed = place([item("a", "demo", 0, 0, 12, 10, { collapsed: true }), item("b", "demo", 0, 2, 12, 3)], 12);
  expect(collapsed.a!.h).toBe(2);
  expect(collapsed.b!.y).toBe(2);
  const flow = place([item("a", "demo", 0, 0, 12, 3), item("b", "demo", 6, 0, 12, 3)], 6);
  expect(flow.a!.w).toBe(6);
  expect(collides(flow.a!, flow.b!)).toBe(false);
});

test("resize clamps to the kind's minimum and to 12 columns; move stays inside the grid", () => {
  const mins = { minW: 2, minH: 3 };
  expect(resizeBox({ x: 8, y: 0, w: 3, h: 5 }, 20, 0, mins).w).toBe(4);
  expect(resizeBox({ x: 0, y: 0, w: 3, h: 5 }, -9, -9, mins)).toEqual({ x: 0, y: 0, w: 2, h: 3 });
  expect(resizeBox({ x: 0, y: 0, w: 3, h: 5 }, 0, -9, { minW: 1, minH: 1 }).h).toBe(2);
  const m = newModel({ active: "l", layouts: [{ id: "l", name: "L", items: [item("demo-1", "demo", 4, 0, 4, 6)] }] });
  expect(changeBox(m, "demo-1", { x: 4, y: 0, w: 4, h: 6 }, { mode: "move", dx: 50, dy: -4 }, demo)).toBe(true);
  expect(activeLayout(m).items[0]).toMatchObject({ x: 8, y: 0 });
  changeBox(m, "demo-1", { x: 8, y: 0, w: 4, h: 6 }, { mode: "resize", dw: -9, dh: -9 }, demo);
  expect(activeLayout(m).items[0]).toMatchObject({ w: 2, h: 3 });
  expect(undo(m)).toBe(true);
  expect(activeLayout(m).items[0]).toMatchObject({ w: 4, h: 6 });
  expect(COLS).toBe(12);
});

test("undo keeps 20 entries and skips entries of deleted layouts", () => {
  const m = newModel(emptyState("D"));
  const it = item("demo-1", "demo", 0, 0, 2, 3);
  activeLayout(m).items.push(it);
  for (let i = 0; i < 25; i++) changeBox(m, "demo-1", { x: it.x, y: it.y, w: 2, h: 3 }, { mode: "move", dx: i % 2 ? -1 : 1, dy: 0 }, demo);
  expect(m.undo.length).toBe(UNDO_MAX);
  m.undo.push({ layoutId: "gone", run: () => void (it.x = 99) });
  expect(undo(m)).toBe(true);
  expect(it.x).not.toBe(99);
});

test("subscribeSource registers, then follows collector and collectorState pushes", async () => {
  await waitFor(() => FakeWebSocket.instances.length > 0);
  last().open();
  const seen: [unknown, SourceState | undefined][] = [];
  const off = subscribeSource("demo-src", { a: 1 }, (d, s) => void seen.push([d, s]));
  await waitFor(() => last().sent.some((m) => m.topic === "collector.dk"));
  expect(fakeCalls().find((c) => c.path === "/api/collectors.register")?.body).toEqual({ source: "demo-src", config: { a: 1 } });
  expect(last().sent).toContainEqual({ op: "sub", topic: "collectorState.dk" });
  last().message({ topic: "collectorState.dk", data: { ok: true, fetchedAt: 5 } });
  last().message({ topic: "collector.dk", data: { n: 1 } });
  expect(seen).toEqual([
    [undefined, { ok: true, fetchedAt: 5 }],
    [{ n: 1 }, { ok: true, fetchedAt: 5 }],
  ]);
  off();
  expect(last().sent).toContainEqual({ op: "unsub", topic: "collector.dk" });
  last().message({ topic: "collector.dk", data: { n: 2 } });
  expect(seen.length).toBe(2);
});

const body = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-id="${id}"]`)!;

test("the host renders layouts, panels, gates and hands renderers update(data, state)", async () => {
  stored = {
    active: "a",
    layouts: [
      {
        id: "a",
        name: "Alpha",
        items: [
          item("demo-1", "demo", 0, 0, 4, 6),
          item("plain-1", "plain", 4, 0, 3, 4),
          item("setup-1", "setup", 0, 6, 4, 4),
          item("demo-2", "demo", 4, 4, 4, 6, { config: { k: 2 }, title: "Second" }),
          item("ghost-1", "ghost", 8, 0, 3, 3),
        ],
      },
      { id: "b", name: "Beta", items: [] },
    ],
  };
  const host = document.createElement("div");
  document.body.append(host);
  const unmount = mountDashboard(host, { dialogs, kinds });
  await waitFor(() => !!host.querySelector('[data-id="demo-1"]'));
  expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Alpha", "Beta"]);
  expect(body(host, "demo-1").querySelector(".db-skel")).not.toBeNull();
  expect(body(host, "ghost-1").textContent).toContain("not available");
  expect(body(host, "demo-2").querySelector("h2")?.textContent).toBe("Second");
  expect(updates.find((u) => u.id === "plain-1")).toEqual({ id: "plain-1", data: undefined, state: undefined });

  await waitFor(() => last().sent.some((m) => m.topic === "collector.dk") && last().sent.some((m) => m.topic === "collector.dk2") && last().sent.some((m) => m.topic === "collector.nk"));
  last().message({ topic: "collector.dk", data: { rows: 3 } });
  last().message({ topic: "collectorState.dk", data: { ok: true, fetchedAt: 9 } });
  expect(updates.at(-1)).toEqual({ id: "demo-1", data: { rows: 3 }, state: { ok: true, fetchedAt: 9 } });
  expect(body(host, "demo-1").querySelector(".db-skel")).toBeNull();

  last().message({ topic: "collectorState.nk", data: { ok: false, error: { code: "source-not-configured", message: "The connection is not set up." }, fetchedAt: null } });
  expect(body(host, "setup-1").textContent).toContain("not set up");
  last().message({ topic: "collectorState.dk2", data: { ok: false, error: { code: "upstream", message: "boom" }, fetchedAt: null } });
  expect(body(host, "demo-2").querySelector('[role="alert"]')?.textContent).toContain("boom");

  expect(ctxs["demo:demo-2"]!.config).toEqual({ k: 2 });
  unmount();
  expect(host.querySelector(".db-panel")).toBeNull();
});

test("every layout edit saves the whole state; keyboard move, collapse, menu remove and move to, undo", async () => {
  stored = {
    active: "a",
    layouts: [
      { id: "a", name: "Alpha", items: [item("demo-1", "demo", 0, 0, 4, 6), item("plain-1", "plain", 4, 0, 3, 4)] },
      { id: "b", name: "Beta", items: [] },
    ],
  };
  const before = saves().length;
  const host = document.createElement("div");
  document.body.append(host);
  const unmount = mountDashboard(host, { dialogs, kinds });
  await waitFor(() => !!host.querySelector('[data-id="plain-1"]'));
  await waitFor(() => last().sent.some((m) => m.topic === "collector.dk"));

  const hdr = body(host, "plain-1").querySelector("header")!;
  hdr.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
  await waitFor(() => saves().length === before + 1);
  const s1 = saves().at(-1)!;
  expect(s1.layouts).toHaveLength(2);
  expect(s1.layouts[0]!.items.find((i) => i.id === "plain-1")).toMatchObject({ x: 5, y: 0 });

  hdr.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, shiftKey: true, bubbles: true }));
  await waitFor(() => saves().length === before + 2);
  expect(saves().at(-1)!.layouts[0]!.items.find((i) => i.id === "plain-1")).toMatchObject({ w: 2 });

  const root = host.firstElementChild!;
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
  await waitFor(() => saves().length === before + 3);
  expect(saves().at(-1)!.layouts[0]!.items.find((i) => i.id === "plain-1")).toMatchObject({ w: 3, x: 5 });

  body(host, "demo-1").querySelector<HTMLElement>('[data-p="collapse"]')!.click();
  await waitFor(() => saves().length === before + 4);
  expect(saves().at(-1)!.layouts[0]!.items.find((i) => i.id === "demo-1")?.collapsed).toBe(true);
  expect(last().sent.filter((m) => m.topic === "collector.dk").pop()).toEqual({ op: "unsub", topic: "collector.dk" });
  body(host, "demo-1").querySelector<HTMLElement>('[data-p="collapse"]')!.click();
  await waitFor(() => saves().length === before + 5);

  body(host, "plain-1").querySelector<HTMLElement>('[data-p="menu"]')!.click();
  const entry = (label: string) => [...document.querySelectorAll<HTMLElement>(".db-menu .nc-menu-item")].find((b) => b.textContent!.includes(label))!;
  entry("Move to Beta").click();
  await waitFor(() => saves().length === before + 6);
  const s6 = saves().at(-1)!;
  expect(s6.layouts[0]!.items.map((i) => i.id)).toEqual(["demo-1"]);
  expect(s6.layouts[1]!.items.map((i) => i.id)).toEqual(["plain-1"]);

  body(host, "demo-1").querySelector<HTMLElement>('[data-p="menu"]')!.click();
  entry("Remove").click();
  await waitFor(() => saves().length === before + 7);
  expect(saves().at(-1)!.layouts[0]!.items).toEqual([]);
  expect(host.querySelector(".db-empty")!.hasAttribute("hidden")).toBe(false);
  expect(notices.some((n) => n.startsWith("Removed"))).toBe(true);
  unmount();
});

test("an unreadable state shows the banner; offscreen panels unsubscribe and resubscribe; add panel saves", async () => {
  unreadable = true;
  stored = { active: "a", layouts: [{ id: "a", name: "Alpha", items: [item("demo-1", "demo", 0, 0, 4, 6)] }] };
  const before = saves().length;
  const host = document.createElement("div");
  document.body.append(host);
  const unmount = mountDashboard(host, { dialogs, kinds });
  await waitFor(() => !!host.querySelector('[data-id="demo-1"]'));
  expect(host.querySelector(".nc-banner")?.textContent).toContain("could not be read");
  expect(saves().length).toBe(before);
  await waitFor(() => last().sent.filter((m) => m.topic === "collector.dk" && m.op === "sub").length > 0);
  const subs = () => last().sent.filter((m) => m.topic === "collector.dk");
  const n = subs().length;
  ioCallback!([{ target: body(host, "demo-1"), isIntersecting: false }]);
  expect(subs().length).toBe(n + 1);
  expect(subs().at(-1)).toEqual({ op: "unsub", topic: "collector.dk" });
  ioCallback!([{ target: body(host, "demo-1"), isIntersecting: true }]);
  await waitFor(() => subs().at(-1)!.op === "sub" && subs().length === n + 2);

  host.querySelector<HTMLElement>('[data-act="add-panel"]')!.click();
  await waitFor(() => saves().length === before + 1);
  const added = saves().at(-1)!.layouts[0]!.items.find((i) => i.id === "demo-2")!;
  expect(added).toMatchObject({ kind: "demo", config: { k: 2 }, w: 4, h: 6 });
  expect(collides({ x: added.x, y: added.y, w: added.w, h: added.h }, { x: 0, y: 0, w: 4, h: 6 })).toBe(false);
  unreadable = false;
  unmount();
});
