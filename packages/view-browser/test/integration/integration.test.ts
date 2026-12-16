import { expect, test } from "bun:test";
import { settingsPages, views } from "../../../ui/src/core/registry";
import { go } from "../../../ui/src/core/router";
import { waitFor } from "../../../ui/test/core/fakes";
import { BinSocket, boot, callsOf, drawn, host, installHarness, last, listeners, paths, q, release, sleep, tab, tick } from "./helpers";

installHarness();

const fav = (): HTMLElement => q(".br-fav");
const dialogHost = (): HTMLElement => q(".nc-viewport-dialog");
const tabEl = (id: string): HTMLElement => q(`[data-id="${id}"]`);

test("the view registers, boots with two tabs and draws a frame", async () => {
  const s = await boot();
  const def = views.get().find((v) => v.id === "browser");
  expect(def?.icon).toBe("browser-window");
  expect(settingsPages.get()).toBeDefined();
  expect(s.url).toContain("/api/browser/stream?t=tk");
  expect(s.binaryType).toBe("arraybuffer");
  expect(paths()).toContain("stream.ticket");
  await waitFor(() => paths().includes("status") && paths().includes("favorites.get"));
  expect(host.querySelectorAll(".nc-tab").length).toBe(2);
  expect(tabEl("a").getAttribute("aria-selected")).toBe("true");
  expect(fav().hidden).toBe(true);
  expect(s.sent.some((m) => m.type === "viewport")).toBe(true);
  expect(s.sent.some((m) => m.type === "visible")).toBe(true);

  s.frame(1, [0xff, 0xd8, 0xff, 0xd9]);
  await waitFor(() => drawn > 0);
  expect(q<HTMLCanvasElement>("canvas").width).toBe(8);
});

test("typing an address navigates the active tab with the raw text", async () => {
  await boot();
  q("nc-address").dispatchEvent(new CustomEvent("nc-navigate", { detail: { url: "cats", text: "cats" }, bubbles: true }));
  await waitFor(() => callsOf("tabs.navigate").length > 0);
  expect(callsOf("tabs.navigate")).toEqual([{ id: "a", url: "cats" }]);
});

test("a click and a key reach the socket as input", async () => {
  const s = await boot();
  const canvas = q<HTMLCanvasElement>("canvas");
  canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20, detail: 1 }));
  canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20, detail: 1 }));
  const inputs = (): Array<{ type: string; action?: string; key?: string }> => s.sent.filter((m) => m.type === "input").map((m) => m.event as never);
  expect(inputs().filter((e) => e.type === "mouse").map((e) => e.action)).toEqual(["down", "up"]);
  q(".br-ime").dispatchEvent(new KeyboardEvent("keydown", { key: "x", code: "KeyX", bubbles: true, cancelable: true }));
  expect(inputs().some((e) => e.type === "key" && e.action === "down" && e.key === "x")).toBe(true);
});

test("a dialog on a background tab marks the tab, shows after activation and is answered", async () => {
  const s = await boot();
  s.text({ type: "dialog", tab: "b", kind: "confirm", message: "Leave?" });
  s.text({ type: "tabs", tabs: [tab("a"), tab("b", { dialog: true })], active: "a" });
  await tick();
  expect(tabEl("b").hasAttribute("data-attention")).toBe(true);
  expect(dialogHost().hidden).toBe(true);

  s.text({ type: "tabs", tabs: [tab("a"), tab("b", { dialog: true })], active: "b" });
  await tick();
  expect(dialogHost().hidden).toBe(false);
  expect(dialogHost().textContent).toContain("Leave?");
  expect(tabEl("b").hasAttribute("data-attention")).toBe(false);

  q('[data-a="ok"]').click();
  expect(s.sent).toContainEqual({ type: "dialogAnswer", tab: "b", accept: true });
  expect(dialogHost().hidden).toBe(true);
});

test("closing the last tab shows Favorites", async () => {
  const s = await boot([tab("a")], "a");
  expect(fav().hidden).toBe(true);
  (tabEl("a").querySelector("[data-close]") as HTMLElement).click();
  await waitFor(() => callsOf("tabs.close").length > 0);
  expect(callsOf("tabs.close")).toEqual([{ id: "a" }]);
  s.text({ type: "tabs", tabs: [], active: undefined });
  await tick();
  expect(fav().hidden).toBe(false);
});

test("a socket drop shows disconnected and the reconnect re-sends viewport and visible", async () => {
  const s = await boot();
  const status = q(".br-streamstat");
  expect(status.hidden).toBe(true);
  s.drop();
  await tick();
  expect(status.hidden).toBe(false);
  expect(status.textContent).not.toBe("");
  await waitFor(() => BinSocket.instances.length > 1, 3000);
  const r = last();
  expect(r).not.toBe(s);
  r.open();
  expect(r.sent.some((m) => m.type === "viewport")).toBe(true);
  expect(r.sent.some((m) => m.type === "visible")).toBe(true);
  expect(status.hidden).toBe(true);
  expect(paths().filter((p) => p === "stream.ticket").length).toBe(2);
});

test("a url route param opens exactly one tab", async () => {
  go("browser", { url: "https://x.test/a" });
  await boot([], undefined);
  await waitFor(() => callsOf("tabs.open").length > 0);
  await tick();
  expect(callsOf("tabs.open")).toEqual([{ url: "https://x.test/a", activate: true }]);
});

test("dispose leaves no listener, timer or socket", async () => {
  const warm = await boot();
  warm.drop();
  release();
  const baseline = listeners.length;
  BinSocket.instances = [];

  const s = await boot();
  expect(listeners.length).toBeGreaterThan(baseline);
  s.drop();
  await tick();
  const tickets = paths().filter((p) => p === "stream.ticket").length;
  release();
  expect(listeners.length).toBe(baseline);
  expect(host.querySelector(".br-fill")).toBeNull();
  const count = BinSocket.instances.length;
  await sleep(1300);
  expect(BinSocket.instances.length).toBe(count);
  expect(paths().filter((p) => p === "stream.ticket").length).toBe(tickets);

  const live = await boot();
  release();
  expect(live.closed).toBe(true);
});
