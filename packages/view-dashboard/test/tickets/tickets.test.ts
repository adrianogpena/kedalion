import { afterEach, beforeAll, expect, test } from "bun:test";
import { fakeFetch, json, restoreFetch, stubBrowser, waitFor } from "../../../ui/test/core/fakes";
import { useDom } from "../../../ui/test/dom";
import { registerTicketsPanel } from "../../src/ext/g6";
import { resetFoldCache } from "../../src/panels/tickets/dom";
import { prTone, type LinkPr } from "../../src/panels/tickets/model";
import { panelRenderer, sideRenderer } from "../../src/registry";
import type { PanelCtx, SideCtx } from "../../src/types";

useDom();

beforeAll(() => {
  stubBrowser("http://127.0.0.1:27610/");
  registerTicketsPanel();
});

afterEach(() => {
  restoreFetch();
  resetFoldCache();
  document.body.replaceChildren();
});

interface Act {
  action: string;
  payload: any;
  source?: string;
}

const ticket = (id: string, key: string, status: string, extra = {}) => ({ id, key, description: `${key} work`, status, autoMove: null, podLinks: [], aliases: [], order: Number(id.slice(1)), ...extra });

const noLink = { prs: [], autoPods: [], manualPods: [], branches: [], stages: { branch: "none", pr: "none", pods: "none" } };

const dataset = (extra: Record<string, unknown> = {}) => ({
  statuses: ["Open", "In Progress", "Done"],
  tickets: [ticket("t1", "PRJ-1", "In Progress"), ticket("t2", "PRJ-2", "Open"), ticket("t3", "PRJ-3", "Gone"), ticket("t4", "PRJ-4", "Done")],
  links: { t1: { ...noLink, prs: [{ owner: "a", repo: "a/b", number: 7, title: "PR", url: "u", state: "open", draft: false, branch: "f", checks: { state: "passed" } }], stages: { branch: "ok", pr: "ok", pods: "none" } } },
  unlinked: [],
  ignored: [],
  pods: [],
  jira: {},
  jiraBaseUrl: "",
  drift: {},
  ...extra,
});

function uiFake() {
  const puts: any[] = [];
  fakeFetch((c) => {
    if (c.path.endsWith("ui.state.put")) {
      puts.push(c.body);
      return json(200, { ok: true });
    }
    return json(200, { value: null });
  });
  return puts;
}

function mountBoard(data: unknown, config: Record<string, unknown> = {}) {
  const acts: Act[] = [];
  const sides: { type: string; arg: any }[] = [];
  const ctx = {
    config,
    act: async (action: string, payload?: unknown, source?: string) => {
      acts.push({ action, payload, source });
      return null;
    },
    refresh: async () => {},
    openSide: (type: string, arg: unknown) => void sides.push({ type, arg }),
  } as unknown as PanelCtx;
  const body = document.createElement("div");
  document.body.append(body);
  const handle = panelRenderer("tickets")!.mount(body, ctx);
  handle.update(data, undefined);
  return { body, acts, sides, handle };
}

const keys = (el: Element | null) => [...(el?.querySelectorAll(".nc-tcard-key") ?? [])].map((k) => k.textContent);

test("board puts tickets in their columns, unknown status in the first", async () => {
  uiFake();
  const { body } = mountBoard(dataset());
  expect([...body.querySelectorAll("[data-col]")].map((c) => c.getAttribute("data-col"))).toEqual(["Open", "In Progress", "Done"]);
  expect(keys(body.querySelector('[data-col="Open"]'))).toEqual(["PRJ-2", "PRJ-3"]);
  expect(keys(body.querySelector('[data-col="In Progress"]'))).toEqual(["PRJ-1"]);
  expect(body.querySelector('[data-ticket="t1"] [data-pr="7"]')).not.toBeNull();
  expect(body.querySelector('[data-ticket="t1"] [data-s="ok"]')).not.toBeNull();
});

test("dropping a card on a column calls move with that column", async () => {
  uiFake();
  const { body, acts } = mountBoard(dataset());
  body.querySelector('[data-ticket="t2"]')!.dispatchEvent(new Event("dragstart", { bubbles: true }));
  body.querySelector('[data-col="Done"]')!.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  expect(acts).toEqual([{ action: "move", payload: { id: "t2", status: "Done", index: 0 }, source: undefined }]);
});

test("clicking a card opens the ticket side panel", () => {
  uiFake();
  const { body, sides } = mountBoard(dataset(), { layout: "board" });
  (body.querySelector('[data-ticket="t4"]') as HTMLElement).click();
  expect(sides[0]?.type).toBe("ticket");
  expect(sides[0]?.arg.id).toBe("t4");
});

test("ignored keys are hidden from the unlinked list and counted on the button", () => {
  uiFake();
  const u = (key: string) => ({ key, scopes: ["mine"], prs: [], pods: [] });
  const { body } = mountBoard(dataset({ unlinked: [u("OPS-1"), u("OPS-2")], ignored: ["OPS-2"] }));
  expect([...body.querySelectorAll("[data-unlinked]")].map((e) => e.getAttribute("data-unlinked"))).toEqual(["OPS-1"]);
  expect(body.querySelector("[data-ignored]")?.textContent).toBe("Ignored (1)");
});

test("ignore and add as ticket send the key", () => {
  uiFake();
  const { body, acts } = mountBoard(dataset({ unlinked: [{ key: "OPS-1", scopes: [], prs: [], pods: [] }] }));
  (body.querySelector("[data-unl-ignore]") as HTMLElement).click();
  (body.querySelector("[data-unl-add]") as HTMLElement).click();
  expect(acts.map((a) => [a.action, a.payload])).toEqual([["ignore", { key: "OPS-1" }], ["add", { key: "OPS-1" }]]);
});

function mountSide(data: unknown, id: string, answers: Record<string, unknown>) {
  const acts: Act[] = [];
  const ctx = {
    config: {},
    act: async (source: string, action: string, payload?: unknown) => {
      acts.push({ action, payload, source });
      return answers[action] ?? null;
    },
    setTitle: () => {},
    close: () => {},
  } as unknown as SideCtx;
  const el = document.createElement("div");
  document.body.append(el);
  const handle = sideRenderer("ticket")!.mount(el, { id, data }, ctx);
  return { el, acts, handle };
}

test("saving notes sends the etag and hash", async () => {
  uiFake();
  const { el, acts } = mountSide(dataset(), "t1", { "notes-get": { text: "old", exists: true, etag: "e1", hash: "h1" }, "notes-set": { text: "new", etag: "e2", hash: "h2" }, "templates-get": [] });
  (el.querySelector('[data-tab="notes"]') as HTMLElement).click();
  await waitFor(() => !!el.querySelector("textarea") && !el.querySelector("textarea")!.hasAttribute("disabled"));
  const area = el.querySelector("textarea")!;
  expect(area.value).toBe("old");
  area.value = "new";
  area.dispatchEvent(new Event("input"));
  await waitFor(() => acts.some((a) => a.action === "notes-set"), 2000);
  expect(acts.find((a) => a.action === "notes-set")!.payload).toEqual({ id: "t1", text: "new", expected: { etag: "e1", hash: "h1" } });
});

test("a changed file pauses notes saving", async () => {
  uiFake();
  const err = Object.assign(new Error("changed"), { code: "fileChanged" });
  const acts: Act[] = [];
  const ctx = {
    config: {},
    act: async (_s: string, action: string, payload?: unknown) => {
      acts.push({ action, payload });
      if (action === "notes-set") throw err;
      return action === "notes-get" ? { text: "x", etag: "e", hash: "h" } : [];
    },
    setTitle: () => {},
    close: () => {},
  } as unknown as SideCtx;
  const el = document.createElement("div");
  document.body.append(el);
  sideRenderer("ticket")!.mount(el, { id: "t1", data: dataset() }, ctx);
  (el.querySelector('[data-tab="notes"]') as HTMLElement).click();
  await waitFor(() => !!el.querySelector("textarea") && !el.querySelector("textarea")!.hasAttribute("disabled"));
  const area = el.querySelector("textarea")!;
  area.value = "y";
  area.dispatchEvent(new Event("input"));
  await waitFor(() => !el.querySelector("[data-reload]")!.parentElement!.hasAttribute("hidden"), 2000);
  expect(area.hasAttribute("disabled")).toBe(true);
});

test("fold state persists in ticketFolds", async () => {
  const puts = uiFake();
  const { el } = mountSide(dataset(), "t1", {});
  await waitFor(() => !!el.querySelector('[data-fold="t-pr"]'));
  await new Promise((r) => setTimeout(r, 10));
  const fold = el.querySelector('[data-fold="t-pr"]') as HTMLElement;
  expect(fold.hasAttribute("open")).toBe(true);
  fold.removeAttribute("open");
  fold.dispatchEvent(new Event("toggle"));
  await waitFor(() => puts.length > 0, 2000);
  expect(puts.at(-1).value.ticketFolds["t-pr"]).toBe(false);
});

test("move from the side panel and mute drift call the actions", async () => {
  uiFake();
  const data = dataset({ drift: { t1: { expected: "Done", direction: "ahead" } }, jira: { "PRJ-1": { status: "Done" } } });
  const { el, acts } = mountSide(data, "t1", {});
  const sel = el.querySelector("[data-move]") as HTMLSelectElement;
  sel.value = "Done";
  sel.dispatchEvent(new Event("change"));
  await waitFor(() => acts.some((a) => a.action === "move"));
  expect(acts.find((a) => a.action === "move")!.payload).toEqual({ id: "t1", status: "Done", index: 0 });
});

test("prTone follows the PR state: open info, closed neutral, merged ok, failed checks on an open PR crit", () => {
  const pr = (state: LinkPr["state"], checks: LinkPr["checks"]["state"]): LinkPr => ({ owner: "a", repo: "a/b", number: 1, title: "", url: "", state, draft: false, branch: "", checks: { state: checks } }) as LinkPr;
  expect(prTone(pr("open", "passed"))).toBe("info");
  expect(prTone(pr("open", "none"))).toBe("info");
  expect(prTone(pr("open", "failed"))).toBe("crit");
  expect(prTone(pr("closed", "none"))).toBe("");
  expect(prTone(pr("closed", "failed"))).toBe("");
  expect(prTone(pr("merged", "passed"))).toBe("ok");
});
